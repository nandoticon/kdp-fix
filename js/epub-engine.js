import {
    encodeEpubPath,
    normalizeEpubPath,
    relativeEpubPath,
    resolveEpubPath,
    decodeEpubText,
    normalizeTextEncoding,
    simplifyLanguage,
    sniffImageMimeType,
    performCompression
} from './utils.js';

export const SUPPORTED_LANGUAGES = ['af', 'ar', 'az', 'be', 'bg', 'bn', 'ca', 'cs', 'cy', 'da', 'de', 'el', 'en', 'es', 'et', 'eu', 'fa', 'fi', 'fr', 'ga', 'gl', 'gu', 'he', 'hi', 'hr', 'hu', 'hy', 'id', 'is', 'it', 'ja', 'ka', 'kk', 'kn', 'ko', 'lt', 'lv', 'mk', 'ml', 'mn', 'mr', 'ms', 'nb', 'nl', 'nn', 'pa', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sq', 'sr', 'sv', 'sw', 'ta', 'te', 'th', 'tr', 'uk', 'ur', 'uz', 'vi', 'zh'];

const DC_NAMESPACE = 'http://purl.org/dc/elements/1.1/';
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';
const MAX_ARCHIVE_ENTRIES = 20000;
const MAX_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;
const MAX_DEFLATE_RATIO = 1032;
const ZIP_OUTPUT_COPIES = 3;
const ZIP_INPUT_COPIES = 2;
const ZIP_CODEC_CHUNK_SIZE = 4096;
const DEFAULT_ZIP_CHUNK_SIZE = 524288;
const ZIP_CODEC_OVERHEAD = 32 * 1024;
const ZIP_MAX_INPUT_CHUNK = 256 * 1024;
const BOUNDED_CONTENT_BYTES = MAX_UNCOMPRESSED_BYTES - ZIP_CODEC_OVERHEAD;
const DEFLATE_RESERVATION_FACTOR = MAX_DEFLATE_RATIO * ZIP_OUTPUT_COPIES + ZIP_INPUT_COPIES;
const STORED_RESERVATION_FACTOR = ZIP_INPUT_COPIES;

function elementsByLocalName(root, localName) {
    return Array.from(root.getElementsByTagName('*')).filter(element => element.localName === localName);
}

function firstByLocalName(root, localName) {
    return elementsByLocalName(root, localName)[0] || null;
}

const PACKAGE_CHILD_ORDER = ['metadata', 'manifest', 'spine', 'guide'];

function ensurePackageChild(opf, localName) {
    const existing = firstByLocalName(opf, localName);
    if (existing) return existing;
    const packageEl = opf.documentElement;
    const child = opf.createElementNS(packageEl.namespaceURI, localName);
    const later = PACKAGE_CHILD_ORDER.slice(PACKAGE_CHILD_ORDER.indexOf(localName) + 1)
        .map(name => firstByLocalName(opf, name))
        .find(Boolean);
    packageEl.insertBefore(child, later || null);
    return child;
}

export class ZipExpansionBudget {
    constructor(initialStored = 0, limit = BOUNDED_CONTENT_BYTES) {
        this.stored = initialStored;
        this.limit = limit;
        this.reserved = 0;
        this.reservations = [];
    }

    reserve(remainingCompressed, reservationFactor) {
        const available = this.limit - this.stored - this.reserved;
        let length = Math.floor(available / reservationFactor);
        if (length < 1) return 0;
        length = Math.min(length, ZIP_MAX_INPUT_CHUNK, remainingCompressed);
        const reservation = length * reservationFactor;
        this.reserved += reservation;
        this.reservations.push(reservation);
        return length;
    }

    releaseReservation() {
        this.reserved -= this.reservations.shift() || 0;
    }

    accept(length) {
        this.stored += length;
    }
}

export class BoundedZipBlobReader {
    constructor(blob) {
        this.blob = blob;
        this.size = blob.size;
        this.initialized = false;
        this.budget = null;
        this.reservationFactor = 0;
    }

    async init() {
        this.initialized = true;
    }

    startEntry(budget, compressionMethod) {
        this.budget = budget;
        this.reservationFactor = compressionMethod === 0
            ? STORED_RESERVATION_FACTOR
            : DEFLATE_RESERVATION_FACTOR;
    }

    async readUint8Array(offset, length) {
        const start = offset < 0 ? 0 : offset;
        const end = Math.min(this.size, start + length);
        if (end <= start) return new Uint8Array(0);
        return new Uint8Array(await this.blob.slice(start, end).arrayBuffer());
    }

    get readable() {
        const reader = this;
        let chunkOffset = 0;
        /** @type {any} */
        let stream;
        stream = new ReadableStream({
            async pull(controller) {
                const total = Number(stream.size?.());
                if (!Number.isFinite(total) || total < 0) {
                    controller.error(new Error('ZIP entry has an invalid compressed size'));
                    return;
                }
                if (!reader.budget || !reader.reservationFactor) {
                    controller.error(new Error('ZIP entry expansion budget is not initialized'));
                    return;
                }
                const remaining = total - chunkOffset;
                if (remaining <= 0) {
                    controller.close();
                    return;
                }
                const length = reader.budget.reserve(remaining, reader.reservationFactor);
                if (!length) {
                    controller.error(new Error('EPUB expands beyond the 512 MiB processing limit'));
                    return;
                }
                const bytes = await reader.readUint8Array((stream.offset || 0) + chunkOffset, length);
                if (bytes.length === 0) {
                    controller.error(new Error('ZIP entry compressed data is truncated'));
                    return;
                }
                chunkOffset += bytes.length;
                controller.enqueue(bytes);
                if (chunkOffset >= total) controller.close();
            }
        });
        stream.offset = 0;
        stream.size = () => 0;
        return stream;
    }
}

const ZIP_ENTRY_OPTIONS = { useWebWorkers: true, useCompressionStream: false };
let activeBudgetedZipReads = 0;

function beginBudgetedZipRead() {
    if (activeBudgetedZipReads++ === 0) {
        zip.configure({ chunkSize: ZIP_CODEC_CHUNK_SIZE });
    }
}

function endBudgetedZipRead() {
    if (--activeBudgetedZipReads === 0) {
        zip.configure({ chunkSize: DEFAULT_ZIP_CHUNK_SIZE });
    }
}

export class BoundedUint8ArrayWriter extends zip.Writer {
    constructor(maxBytes, onAccepted = null) {
        super();
        this.maxBytes = maxBytes;
        this.byteLength = 0;
        this.chunks = [];
        this.onAccepted = onAccepted;
    }

    writeUint8Array(chunk) {
        if (this.byteLength + chunk.length > this.maxBytes) {
            throw new Error('EPUB expands beyond the 512 MiB processing limit');
        }
        super.writeUint8Array(chunk);
        this.chunks.push(chunk);
        this.byteLength += chunk.length;
        if (this.onAccepted) this.onAccepted(chunk.length);
    }

    getData() {
        const result = new Uint8Array(this.byteLength);
        let offset = 0;
        for (let index = 0; index < this.chunks.length; index++) {
            const chunk = this.chunks[index];
            result.set(chunk, offset);
            offset += chunk.length;
            this.chunks[index] = null;
        }
        this.chunks.length = 0;
        return result;
    }
}

function getTextByLocalName(root, localName) {
    return elementsByLocalName(root, localName)
        .find(element => element.namespaceURI === DC_NAMESPACE)?.textContent?.trim() || '';
}

export class EPUBBook {
    constructor() {
        this.optimizations = [];
        this.metadata = { title: '', author: '', language: '', series: '', description: '', publisher: '', rights: '', date: '' };
        this.opfPath = '';
        this.coverUrl = null;
        this.files = Object.create(null);
        this.binary_files = Object.create(null);
    }

    addOptimization(id, status, payload = null) {
        this.optimizations.push({ id, status, payload });
    }

    async readEPUB(blob) {
        const sourceReader = new BoundedZipBlobReader(blob);
        beginBudgetedZipRead();
        const reader = new zip.ZipReader(sourceReader);
        try {
            const entries = await reader.getEntries();
            if (entries.length > MAX_ARCHIVE_ENTRIES) {
                throw new Error(`EPUB contains too many archive entries (limit: ${MAX_ARCHIVE_ENTRIES})`);
            }

            let totalDeclaredBytes = 0;
            let totalActualBytes = 0;
            const readEntry = async entry => {
                const budget = new ZipExpansionBudget(totalActualBytes);
                sourceReader.startEntry(budget, entry.compressionMethod);
                const writer = new BoundedUint8ArrayWriter(budget.limit - totalActualBytes, length => {
                    budget.releaseReservation();
                    budget.accept(length);
                });
                const bytes = await entry.getData(writer, ZIP_ENTRY_OPTIONS);
                totalActualBytes = budget.stored;
                if (totalActualBytes > MAX_UNCOMPRESSED_BYTES) {
                    throw new Error('EPUB expands beyond the 512 MiB processing limit');
                }
                return bytes;
            };
            for (const entry of entries) {
                const filename = normalizeEpubPath(entry.filename);
                if (entry.directory || !filename) continue;
                const uncompressedSize = Number(entry.uncompressedSize);
                if (Number.isFinite(uncompressedSize) && uncompressedSize > 0) {
                    totalDeclaredBytes += uncompressedSize;
                    if (totalDeclaredBytes > MAX_UNCOMPRESSED_BYTES) {
                        throw new Error('EPUB expands beyond the 512 MiB processing limit');
                    }
                }
                const ext = filename.split('.').pop().toLowerCase();
                const bytes = await readEntry(entry);
                if (filename === 'mimetype') {
                    this.files[filename] = new TextDecoder().decode(bytes);
                } else if (['html', 'xhtml', 'htm', 'xml', 'svg', 'css', 'opf', 'ncx', 'txt'].includes(ext)) {
                    this.files[filename] = decodeEpubText(bytes);
                } else {
                    this.binary_files[filename] = bytes;
                }
            }
        } finally {
            try {
                await reader.close();
            } finally {
                endBudgetedZipRead();
            }
        }
    }

    parseMetadata() {
        const parser = new DOMParser();
        if (!('META-INF/container.xml' in this.files)) throw new Error('EPUB is missing META-INF/container.xml');
        const meta_inf = parser.parseFromString(this.files['META-INF/container.xml'], 'text/xml');
        if (firstByLocalName(meta_inf, 'parsererror')) throw new Error('EPUB container.xml is not valid XML');

        for (const rootfile of elementsByLocalName(meta_inf, 'rootfile')) {
            if (rootfile.getAttribute('media-type') === 'application/oebps-package+xml') {
                this.opfPath = normalizeEpubPath(rootfile.getAttribute('full-path') || '');
                break;
            }
        }

        if (!this.opfPath || !(this.opfPath in this.files)) {
            throw new Error('EPUB container does not reference a readable package document');
        }

        const opf = parser.parseFromString(this.files[this.opfPath], 'text/xml');
        if (firstByLocalName(opf, 'parsererror')) throw new Error('EPUB package document is not valid XML');
        this.metadata.title = getTextByLocalName(opf, 'title');
        this.metadata.author = getTextByLocalName(opf, 'creator');
        this.metadata.language = getTextByLocalName(opf, 'language');
        this.metadata.description = getTextByLocalName(opf, 'description');
        this.metadata.publisher = getTextByLocalName(opf, 'publisher');
        this.metadata.rights = getTextByLocalName(opf, 'rights');
        this.metadata.date = getTextByLocalName(opf, 'date');

        const metaSeries = elementsByLocalName(opf, 'meta').find(meta => meta.getAttribute('name') === 'calibre:series');
        if (metaSeries) this.metadata.series = metaSeries.getAttribute('content') || '';

        if (this.files.mimetype?.trim() !== 'application/epub+zip') {
            this.files.mimetype = 'application/epub+zip';
            this.addOptimization('opt_mimetype_applied', 'applied');
        }
    }

    findCover() {
        const parser = new DOMParser();
        if (!(this.opfPath in this.files)) return;
        const opf = parser.parseFromString(this.files[this.opfPath], 'text/xml');

        if (firstByLocalName(opf, 'parsererror')) throw new Error('EPUB package document is not valid XML');
        const metaCover = elementsByLocalName(opf, 'meta').find(meta => meta.getAttribute('name') === 'cover');
        let coverId = metaCover?.getAttribute('content');

        let coverItem = elementsByLocalName(opf, 'item')
            .find(item => item.getAttribute('properties')?.split(/\s+/).includes('cover-image'));
        if (!coverItem && coverId) {
            coverItem = elementsByLocalName(opf, 'item').find(item => item.getAttribute('id') === coverId);
        }

        if (coverItem) {
            const fullPath = resolveEpubPath(this.opfPath, coverItem.getAttribute('href'));

            if (fullPath in this.binary_files) {
                const mediaType = coverItem.getAttribute('media-type') || 'image/jpeg';
                const blob = new Blob([this.binary_files[fullPath]], { type: mediaType });
                if (this.coverUrl) URL.revokeObjectURL(this.coverUrl);
                this.coverUrl = URL.createObjectURL(blob);
            }
        }
    }

    async runAllOptimizations(options = {}) {
        this.detectAndFixLanguage();
        this.fixEncoding();
        this.fixBodyIdLink();
        this.fixStrayIMG();
        await this.splitChapters();
        this.generateTOC();
        this.validateLinks();
        this.filterCSS();
        this.optimizePageFlip();
        this.runA11yAssistant();
        await this.compressImages({ recompress: options.recompressImages !== false });
        this.preserveFonts();
    }

    updateMetadata(newMeta) {
        if (!this.opfPath || !(this.opfPath in this.files)) {
            throw new Error('Cannot update metadata: EPUB package document is missing');
        }
        const parser = new DOMParser();
        const opf = parser.parseFromString(this.files[this.opfPath], 'text/xml');
        if (firstByLocalName(opf, 'parsererror')) throw new Error('Cannot update metadata: package document is not valid XML');
        const metadata = ensurePackageChild(opf, 'metadata');

        const setTag = (tagName, value) => {
            const localName = tagName.slice(tagName.indexOf(':') + 1);
            let tag = elementsByLocalName(metadata, localName)
                .find(element => element.namespaceURI === DC_NAMESPACE);
            if (!tag) {
                let prefix = opf.lookupPrefix(DC_NAMESPACE);
                if (!prefix) {
                    prefix = 'dc';
                    opf.documentElement.setAttributeNS(XMLNS_NAMESPACE, `xmlns:${prefix}`, DC_NAMESPACE);
                }
                tag = opf.createElementNS(DC_NAMESPACE, `${prefix}:${localName}`);
                metadata.appendChild(tag);
            }
            tag.textContent = value;
        };

        if (Object.hasOwn(newMeta, 'title')) setTag('dc:title', newMeta.title);
        if (Object.hasOwn(newMeta, 'author')) setTag('dc:creator', newMeta.author);
        if (Object.hasOwn(newMeta, 'language')) setTag('dc:language', newMeta.language);
        if (Object.hasOwn(newMeta, 'description')) setTag('dc:description', newMeta.description);
        if (Object.hasOwn(newMeta, 'publisher')) setTag('dc:publisher', newMeta.publisher);
        if (Object.hasOwn(newMeta, 'rights')) setTag('dc:rights', newMeta.rights);
        if (Object.hasOwn(newMeta, 'date')) setTag('dc:date', newMeta.date);
        if (Object.hasOwn(newMeta, 'series')) {
            let series = elementsByLocalName(metadata, 'meta')
                .find(meta => meta.getAttribute('name') === 'calibre:series');
            if (!series) {
                series = opf.createElementNS(metadata.namespaceURI, 'meta');
                series.setAttribute('name', 'calibre:series');
                metadata.appendChild(series);
            }
            series.setAttribute('content', newMeta.series);
        }

        this.metadata = { ...this.metadata, ...newMeta };
        this.files[this.opfPath] = new XMLSerializer().serializeToString(opf);
        this.addOptimization('opt_metadata', 'applied');
    }

    detectAndFixLanguage() {
        const allowed = SUPPORTED_LANGUAGES;

        let current = simplifyLanguage(this.metadata.language || '');
        if (allowed.includes(current)) {
            this.addOptimization('opt_lang_verified', 'verified', current);
            return;
        }

        const detected = this.detectLanguageFromText();
        if (detected) {
            this.updateMetadata({ language: detected });
            this.addOptimization('opt_lang_applied', 'applied', detected);
            return;
        }

        this.addOptimization('opt_lang_warning', 'warning');
    }

    detectLanguageFromText() {
        const stopWords = {
            en: ['the', 'and', 'of', 'to', 'in', 'a', 'is', 'that', 'it', 'for', 'was', 'on', 'with', 'as', 'by', 'this', 'from', 'or', 'an', 'be', 'have', 'has', 'had', 'not', 'but', 'they', 'he', 'she', 'we', 'you', 'i', 'are', 'were', 'been', 'will', 'would', 'can', 'could', 'if', 'then', 'than', 'so', 'up', 'out', 'about', 'into', 'over', 'after', 'before', 'between', 'under', 'again', 'here', 'there', 'when', 'where', 'why', 'how', 'all', 'any', 'both', 'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no', 'nor', 'only', 'own', 'same', 'too', 'very', 'just', 'now', 'also', 'back', 'even', 'still', 'way', 'well', 'get', 'got', 'made', 'make', 'take', 'took', 'come', 'came', 'see', 'saw', 'know', 'knew', 'think', 'thought', 'say', 'said', 'go', 'went', 'do', 'did', 'does', 'done'],
            es: ['el', 'la', 'de', 'que', 'y', 'en', 'un', 'ser', 'se', 'no', 'por', 'con', 'para', 'una', 'su', 'al', 'lo', 'como', 'mas', 'o', 'pero', 'sus', 'le', 'ya', 'este', 'si', 'me', 'hasta', 'hay', 'donde', 'quien', 'desde', 'todo', 'nos', 'durante', 'todos', 'uno', 'les', 'ni', 'contra', 'otros', 'ese', 'eso', 'ante', 'ellos', 'e', 'esto', 'mi', 'antes', 'algunos', 'unos', 'yo', 'otro', 'otras', 'otra', 'tanto', 'esa', 'estos', 'mucho', 'quienes', 'nada', 'muchos', 'cual', 'poco', 'ella', 'estar', 'estas', 'algunas', 'algo', 'nosotros', 'vosotros', 'ellos', 'ellas', 'usted', 'ustedes', 'mio', 'mia', 'mios', 'mias', 'tuyo', 'tuya', 'tuyos', 'tuyas', 'suyo', 'suya', 'suyos', 'suyas', 'nuestro', 'nuestra', 'nuestros', 'nuestras', 'vuestro', 'vuestra', 'vuestros', 'vuestras'],
            pt: ['o', 'a', 'de', 'que', 'e', 'do', 'da', 'em', 'um', 'para', 'com', 'na', 'os', 'as', 'uma', 'mais', 'ao', 'ele', 'por', 'se', 'nao', 'isso', 'dos', 'das', 'pelo', 'pela', 'pelos', 'pelas', 'uns', 'umas', 'num', 'numa', 'nuns', 'numas', 'no', 'nos', 'nas', 'dele', 'dela', 'deles', 'delas', 'este', 'esta', 'estes', 'estas', 'esse', 'essa', 'esses', 'essas', 'aquele', 'aquela', 'aqueles', 'aquelas', 'isto', 'aquilo', 'eu', 'tu', 'ela', 'vos', 'eles', 'elas', 'me', 'te', 'lhe', 'lhes', 'meu', 'minha', 'meus', 'minhas', 'teu', 'tua', 'teus', 'tuas', 'seu', 'sua', 'seus', 'suas', 'nosso', 'nossa', 'nossos', 'nossas', 'vosso', 'vossa', 'vossos', 'vossas', 'tambem', 'mas', 'ou', 'se', 'como', 'quando', 'onde', 'porque', 'entao', 'assim', 'ainda', 'ja', 'so', 'muito', 'muita', 'muitos', 'muitas'],
            fr: ['le', 'la', 'de', 'et', 'les', 'des', 'un', 'une', 'du', 'en', 'est', 'que', 'pour', 'pas', 'sur', 'avec', 'ne', 'se', 'au', 'ce', 'il', 'elle', 'nous', 'vous', 'ils', 'elles', 'je', 'tu', 'on', 'mais', 'ou', 'si', 'car', 'ni', 'or', 'donc', 'qui', 'quoi', 'dont', 'quand', 'comment', 'pourquoi', 'combien', 'cet', 'cette', 'ces', 'mon', 'ma', 'mes', 'ton', 'ta', 'tes', 'son', 'sa', 'ses', 'notre', 'nos', 'votre', 'vos', 'leur', 'leurs', 'y', 'me', 'te', 'lui', 'moi', 'toi', 'soi', 'eux', 'aussi', 'bien', 'tout', 'tous', 'toute', 'toutes', 'autre', 'autres', 'meme', 'memes', 'sans', 'sous', 'vers', 'chez', 'entre', 'pendant', 'depuis', 'avant', 'apres', 'lors', 'lorsque'],
            de: ['der', 'die', 'und', 'in', 'den', 'von', 'zu', 'das', 'mit', 'sich', 'des', 'auf', 'fur', 'ist', 'im', 'dem', 'nicht', 'ein', 'eine', 'als', 'auch', 'es', 'an', 'werden', 'aus', 'er', 'hat', 'dass', 'sie', 'nach', 'wird', 'bei', 'einer', 'um', 'am', 'sind', 'noch', 'wie', 'einem', 'ueber', 'einen', 'so', 'zum', 'war', 'haben', 'nur', 'oder', 'aber', 'vor', 'zur', 'bis', 'mehr', 'durch', 'man', 'sein', 'wurde', 'sei', 'bin', 'bist', 'seid', 'waren', 'gewesen', 'habe', 'hast', 'hatte', 'haetten', 'wuerden', 'kann', 'koennen', 'konnte', 'koennten', 'muss', 'muessen', 'musste', 'mussten', 'soll', 'sollen', 'sollte', 'sollten', 'will', 'wollen', 'wollte', 'wollten', 'darf', 'duerfen', 'durfte', 'duerften', 'ich', 'du', 'wir', 'ihr', 'mich', 'dich', 'uns', 'euch', 'mir', 'dir', 'ihm', 'ihr', 'ihnen'],
            it: ['il', 'di', 'che', 'e', 'la', 'il', 'un', 'a', 'per', 'in', 'non', 'una', 'su', 'con', 'del', 'al', 'da', 'si', 'lo', 'le', 'i', 'gli', 'l', 'uno', 'alcuni', 'alcune', 'altro', 'altra', 'altri', 'altre', 'questo', 'questa', 'questi', 'queste', 'quello', 'quella', 'quelli', 'quelle', 'io', 'tu', 'lui', 'lei', 'noi', 'voi', 'loro', 'mi', 'ti', 'ci', 'vi', 'li', 'ne', 'gli', 'dei', 'degli', 'delle', 'dello', 'della', 'allo', 'alla', 'ai', 'agli', 'alle', 'dal', 'dallo', 'dalla', 'dai', 'dagli', 'dalle', 'nel', 'nello', 'nella', 'nei', 'negli', 'nelle', 'sul', 'sullo', 'sulla', 'sui', 'sugli', 'sulle', 'col', 'collo', 'colla', 'coi', 'cogli', 'colle', 'anche', 'bene', 'molto', 'molta', 'molti', 'molte', 'tutto', 'tutti', 'tutta', 'tutte', 'stesso', 'stessa', 'stessi', 'stesse'],
            nl: ['de', 'het', 'een', 'en', 'van', 'in', 'is', 'dat', 'op', 'te', 'zijn', 'voor', 'met', 'aan', 'er', 'maar', 'om', 'ook', 'niet', 'nog', 'was', 'waren', 'wordt', 'worden', 'werd', 'werden', 'geworden', 'heeft', 'hebben', 'had', 'hadden', 'gehad', 'kan', 'kunnen', 'kon', 'konden', 'gekund', 'zal', 'zullen', 'zou', 'zouden', 'moet', 'moeten', 'moest', 'moesten', 'gemoeten', 'mag', 'mogen', 'mocht', 'mochten', 'gemogen', 'wil', 'willen', 'wou', 'wouden', 'gewild', 'ben', 'bent', 'geweest', 'heb', 'hebt', 'doe', 'doet', 'doen', 'deed', 'deden', 'gedaan', 'ik', 'jij', 'hij', 'zij', 'wij', 'jullie', 'zij', 'mij', 'jou', 'hem', 'haar', 'ons', 'jullie', 'hen', 'me', 'je', 'ze', 'ons', 'jullie', 'hun'],
            ru: ['и', 'в', 'не', 'на', 'я', 'что', 'он', 'с', 'это', 'а', 'как', 'по', 'но', 'из', 'у', 'к', 'за', 'от', 'то', 'же', 'вы', 'мы', 'о', 'со', 'до', 'при', 'без', 'над', 'под', 'про', 'для', 'через', 'между', 'перед', 'после', 'около', 'возле', 'вокруг', 'вдоль', 'сквозь', 'мимо', 'так', 'вот', 'ли', 'бы', 'же', 'ни', 'или', 'да', 'нет', 'уже', 'еще', 'ещё', 'только', 'очень', 'тут', 'там', 'где', 'когда', 'как', 'почему', 'зачем', 'чтобы', 'если', 'потому', 'также', 'тоже', 'всё', 'все', 'этот', 'эта', 'это', 'эти', 'тот', 'та', 'те', 'того', 'той', 'тех', 'тому', 'тому', 'тем', 'том', 'том', 'ты', 'он', 'она', 'оно', 'они', 'меня', 'тебя', 'его', 'её', 'ее', 'нас', 'вас', 'их', 'мне', 'тебе', 'ему', 'ей', 'нам', 'вам', 'им', 'мной', 'тобой', 'им', 'ей', 'нами', 'вами', 'ими']
        };
        const text = Object.keys(this.files)
            .filter(path => /\.(xhtml|html|htm)$/i.test(path))
            .map(path => this.files[path])
            .join(' ')
            .toLowerCase()
            .replace(/<[^>]+>/g, ' ');
        const words = text.split(/[^\p{L}]+/u).filter(Boolean);
        if (words.length < 30) return null;
        const scores = {};
        for (const lang of Object.keys(stopWords)) {
            const set = new Set(stopWords[lang]);
            scores[lang] = words.reduce((count, word) => count + (set.has(word) ? 1 : 0), 0);
        }
        const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
        const [bestLang, bestScore] = ranked[0];
        const secondScore = ranked[1][1];
        if (bestScore < 12) return null;
        const margin = secondScore > 0 ? bestScore / secondScore : Infinity;
        if (margin < 1.6) return null;
        if (bestScore / words.length < 0.025) return null;
        return bestLang;
    }

    fixEncoding() {
        let count = 0;
        for (const f in this.files) {
            const original = this.files[f];
            const content = normalizeTextEncoding(original, f);
            this.files[f] = content;
            if (content !== original) count++;
        }
        if (count) this.addOptimization('opt_encoding_applied', 'applied', count);
        else this.addOptimization('opt_encoding_verified', 'verified');
    }

    fixBodyIdLink() {
        const parser = new DOMParser();
        const bodyIDList = [];

        for (const f in this.files) {
            if (/\.(?:html?|xhtml)$/i.test(f)) {
                const dom = parser.parseFromString(this.files[f], 'text/html');
                const body = dom.getElementsByTagName('body')[0];
                if (body?.id) {
                    bodyIDList.push(`${normalizeEpubPath(f)}#${body.id}`);
                }
            }
        }

        let count = 0;
        for (const f in this.files) {
            if (!/\.(?:html?|xhtml)$/i.test(f)) continue;
            const doc = parser.parseFromString(this.files[f], 'text/html');
            let changed = false;
            doc.querySelectorAll('a[href]').forEach(link => {
                const href = link.getAttribute('href');
                if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return;
                const [pathPart, fragment] = href.split('#', 2);
                if (!fragment) return;
                const targetPath = pathPart ? resolveEpubPath(f, pathPart) : normalizeEpubPath(f);
                let decodedFragment;
                try {
                    decodedFragment = decodeURIComponent(fragment);
                } catch {
                    return;
                }
                if (!bodyIDList.includes(`${targetPath}#${decodedFragment}`)) return;
                link.setAttribute('href', encodeEpubPath(relativeEpubPath(f, targetPath)));
                changed = true;
                count++;
            });
            if (changed) this.files[f] = new XMLSerializer().serializeToString(doc);
        }
        if (count) this.addOptimization('opt_body_id_applied', 'applied', count);
        else this.addOptimization('opt_body_id_verified', 'verified');
    }

    fixStrayIMG() {
        const parser = new DOMParser();
        let count = 0;
        for (const f in this.files) {
            if (/\.(?:html?|xhtml)$/i.test(f)) {
                const doc = parser.parseFromString(this.files[f], 'text/html');
                const imgs = doc.querySelectorAll('img:not([src])');
                if (imgs.length) {
                    imgs.forEach(img => img.remove());
                    this.files[f] = new XMLSerializer().serializeToString(doc);
                    count += imgs.length;
                }
            }
        }
        if (count) this.addOptimization('opt_stray_img_applied', 'applied', count);
        else this.addOptimization('opt_stray_img_verified', 'verified');
    }

    generateTOC() {
        const parser = new DOMParser();
        if (!this.opfPath || !(this.opfPath in this.files)) {
            this.addOptimization('opt_toc_warning', 'warning');
            return;
        }
        const opf = parser.parseFromString(this.files[this.opfPath], 'text/xml');
        if (firstByLocalName(opf, 'parsererror')) {
            this.addOptimization('opt_toc_warning', 'warning');
            return;
        }

        const items = elementsByLocalName(opf, 'item');
        const hasTOC = items.some(item =>
            item.getAttribute('properties')?.split(/\s+/).includes('nav') ||
            item.getAttribute('media-type') === 'application/x-dtbncx+xml'
        );

        if (hasTOC) {
            this.addOptimization('opt_toc_verified', 'verified');
            return;
        }

        const manifest = new Map(items.map(item => [
            item.getAttribute('id'),
            resolveEpubPath(this.opfPath, item.getAttribute('href') || '')
        ]));
        const spine = elementsByLocalName(opf, 'spine')[0];
        const readingOrder = spine
            ? elementsByLocalName(spine, 'itemref')
                .filter(itemref => itemref.getAttribute('linear') !== 'no')
                .map(itemref => manifest.get(itemref.getAttribute('idref')))
                .filter(path => path && this.files[path] !== undefined)
            : [];
        const headings = [];
        let generatedId = 0;
        for (const f of readingOrder) {
            if (!/\.(?:html?|xhtml)$/i.test(f)) continue;
            const doc = parser.parseFromString(this.files[f], 'text/html');
            const hTags = doc.querySelectorAll('h1, h2, h3');
            hTags.forEach(h => {
                if (h.textContent.trim()) {
                    if (!h.id) {
                        const ids = new Set(Array.from(doc.querySelectorAll('[id]'), element => element.id));
                        do {
                            h.id = `kdp-toc-${++generatedId}`;
                        } while (ids.has(h.id));
                    }
                    headings.push({ title: h.textContent.trim(), path: f, id: h.id });
                }
            });
            if (hTags.length > 0) this.files[f] = new XMLSerializer().serializeToString(doc);
        }

        if (headings.length === 0) {
            this.addOptimization('opt_toc_warning', 'warning');
            return;
        }

        const opfDir = this.opfPath.includes('/') ? this.opfPath.substring(0, this.opfPath.lastIndexOf('/') + 1) : '';
        const navPath = normalizeEpubPath(opfDir + 'nav.xhtml');
        const escapeHtml = value => value.replace(/[&<>"']/g, char => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&apos;'
        })[char]);
        const navHtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Table of Contents</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Table of Contents</h1>
    <ol>
      ${headings.map(h => {
            const link = `${encodeEpubPath(relativeEpubPath(navPath, h.path))}#${encodeURIComponent(h.id)}`;
            return `<li><a href="${escapeHtml(link)}">${escapeHtml(h.title)}</a></li>`;
        }).join('\n      ')}
    </ol>
  </nav>
</body>
</html>`;

        this.files[navPath] = navHtml;

        // Try to register in manifest, but don't fail if OPF is broken
        try {
            const manifest = ensurePackageChild(opf, 'manifest');

            let navItem = items.find(item =>
                item.getAttribute('properties')?.split(/\s+/).includes('nav') ||
                normalizeEpubPath(resolveEpubPath(this.opfPath, item.getAttribute('href') || '')) === navPath
            );
            if (!navItem) {
                navItem = opf.createElementNS(manifest.namespaceURI, 'item');
                let id = 'nav';
                let suffix = 1;
                while (opf.getElementById(id) || items.some(item => item.getAttribute('id') === id)) {
                    id = `nav-${suffix++}`;
                }
                navItem.setAttribute('id', id);
                manifest.appendChild(navItem);
            } else if (!navItem.getAttribute('id')) {
                let suffix = items.length + 1;
                let id = `nav-${suffix++}`;
                while (items.some(item => item.getAttribute('id') === id)) {
                    id = `nav-${suffix++}`;
                }
                navItem.setAttribute('id', id);
            }
            navItem.setAttribute('href', relativeEpubPath(this.opfPath, navPath));
            navItem.setAttribute('media-type', 'application/xhtml+xml');
            const properties = new Set((navItem.getAttribute('properties') || '').split(/\s+/).filter(Boolean));
            properties.add('nav');
            navItem.setAttribute('properties', [...properties].join(' '));

            this.files[this.opfPath] = new XMLSerializer().serializeToString(opf);
            this.addOptimization('opt_toc_applied', 'applied', headings.length);
        } catch (e) {
            console.error('Unable to register generated EPUB navigation:', e);
            this.addOptimization('opt_toc_applied_fail', 'warning', headings.length);
        }
    }

    validateLinks() {
        const parser = new DOMParser();
        const allIds = new Set();

        for (const f in this.files) {
            if (/\.(?:html?|xhtml)$/i.test(f)) {
                const doc = parser.parseFromString(this.files[f], 'text/html');
                doc.querySelectorAll('[id]').forEach(el => allIds.add(`${normalizeEpubPath(f)}#${el.id}`));
                allIds.add(normalizeEpubPath(f));
            }
        }

        let fixedCount = 0;
        let unresolvedCount = 0;
        for (const f in this.files) {
            if (/\.(?:html?|xhtml)$/i.test(f)) {
                const doc = parser.parseFromString(this.files[f], 'text/html');
                const links = doc.querySelectorAll('a[href]');
                let changed = false;

                links.forEach(link => {
                    const href = link.getAttribute('href');
                    if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return;
                    const [pathPart, fragment = ''] = href.split('#', 2);
                    const targetFile = pathPart ? resolveEpubPath(f, pathPart) : normalizeEpubPath(f);
                    let decodedFragment;
                    try {
                        decodedFragment = decodeURIComponent(fragment);
                    } catch {
                        return;
                    }
                    const target = decodedFragment ? `${targetFile}#${decodedFragment}` : targetFile;
                    if (allIds.has(target)) return;

                    if (allIds.has(targetFile)) {
                        link.setAttribute('href', `${encodeEpubPath(relativeEpubPath(f, targetFile))}${decodedFragment ? `#${encodeURIComponent(decodedFragment)}` : ''}`);
                        changed = true;
                        fixedCount++;
                    } else if (fragment && !pathPart) {
                        link.removeAttribute('href');
                        changed = true;
                        fixedCount++;
                    } else {
                        unresolvedCount++;
                    }
                });

                if (changed) this.files[f] = new XMLSerializer().serializeToString(doc);
            }
        }

        if (fixedCount > 0) this.addOptimization('opt_links_applied', 'applied', fixedCount);
        if (unresolvedCount > 0) this.addOptimization('opt_links_warning', 'warning', unresolvedCount);
        if (!fixedCount && !unresolvedCount) this.addOptimization('opt_links_verified', 'verified');
    }

    filterCSS() {
        let count = 0;
        for (const f in this.files) if (f.toLowerCase().endsWith('.css')) count++;
        if (count) this.addOptimization('opt_css_skipped', 'skipped', count);
        else this.addOptimization('opt_css_verified', 'verified');
    }

    splitHtmlDocument(content) {
        const parser = new DOMParser();
        const doc = parser.parseFromString(content, 'text/html');
        if (!doc || !doc.body) return [content];

        let level = 'h1';
        let headings = Array.from(doc.body.querySelectorAll('h1'));
        if (headings.length <= 1) {
            const h2s = Array.from(doc.body.querySelectorAll('h2'));
            if (h2s.length > 1) {
                level = 'h2';
                headings = h2s;
            } else {
                return [content];
            }
        }
        if (headings.length <= 1) return [content];

        const groups = [];
        let current = null;
        const prelude = [];
        for (const node of Array.from(doc.body.childNodes)) {
            const isHeading = node.nodeType === 1 && String(node.nodeName).toLowerCase() === level;
            if (isHeading) {
                if (current) groups.push(current);
                current = [node];
            } else if (current) {
                current.push(node);
            } else {
                prelude.push(node);
            }
        }
        if (current) groups.push(current);
        if (groups.length <= 1) return [content];
        if (prelude.length) groups[0] = [...prelude, ...groups[0]];

        const hasXmlDecl = content.trim().startsWith('<?xml');
        const parts = groups.map(groupNodes => {
            const newDoc = parser.parseFromString('<html><head></head><body></body></html>', 'text/html');
            if (doc.head) newDoc.head.innerHTML = doc.head.innerHTML;
            for (const node of groupNodes) newDoc.body.appendChild(node.cloneNode(true));
            let serialized = new XMLSerializer().serializeToString(newDoc.documentElement);
            if (hasXmlDecl) serialized = `<?xml version="1.0" encoding="UTF-8"?>\n${serialized}`;
            return serialized;
        });
        return parts;
    }

    async splitChapters() {
        if (!this.opfPath || !(this.opfPath in this.files)) {
            this.addOptimization('opt_split_warning', 'warning');
            return;
        }
        const parser = new DOMParser();
        const opf = parser.parseFromString(this.files[this.opfPath], 'text/xml');
        if (firstByLocalName(opf, 'parsererror')) {
            this.addOptimization('opt_split_warning', 'warning');
            return;
        }

        const manifestEl = ensurePackageChild(opf, 'manifest');
        const spineEl = firstByLocalName(opf, 'spine');
        if (!spineEl) {
            this.addOptimization('opt_split_verified', 'verified');
            return;
        }

        const idByPath = new Map();
        const pathById = new Map();
        for (const item of elementsByLocalName(opf, 'item')) {
            const id = item.getAttribute('id');
            const href = item.getAttribute('href') || '';
            const path = resolveEpubPath(this.opfPath, href);
            if (id) { idByPath.set(path, id); pathById.set(id, path); }
        }

        const spineIdrefs = elementsByLocalName(spineEl, 'itemref').map(ir => ir.getAttribute('idref'));

        let createdFiles = 0;
        const newSpineEntries = [];

        try {
            for (const idref of spineIdrefs) {
                const filePath = pathById.get(idref);
                if (!filePath || !(filePath in this.files) || !/\.(?:html?|xhtml)$/i.test(filePath)) {
                    newSpineEntries.push({ split: false, idref });
                    continue;
                }
                const parts = this.splitHtmlDocument(this.files[filePath]);
                if (parts.length <= 1) {
                    newSpineEntries.push({ split: false, idref });
                    continue;
                }
                this.files[filePath] = parts[0];
                const newPaths = [filePath];
                const dir = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/') + 1) : '';
                const base = filePath.includes('/') ? filePath.slice(filePath.lastIndexOf('/') + 1) : filePath;
                const stem = base.replace(/\.[^.]+$/, '');
                const ext = base.match(/\.[^.]+$/)?.[0] || '.xhtml';
                for (let i = 1; i < parts.length; i++) {
                    let suffix = i + 1;
                    let candidate = normalizeEpubPath(`${dir}${stem}-${suffix}${ext}`);
                    while (this.files[candidate] !== undefined || this.binary_files[candidate] !== undefined) {
                        suffix++;
                        candidate = normalizeEpubPath(`${dir}${stem}-${suffix}${ext}`);
                    }
                    this.files[candidate] = parts[i];
                    newPaths.push(candidate);
                    createdFiles++;
                }
                newSpineEntries.push({ split: true, originalPath: filePath, originalIdref: idref, newPaths });
            }

            // Add manifest items for new paths.
            for (const entry of newSpineEntries) {
                if (!entry.split) continue;
                for (const p of entry.newPaths) {
                    if (p === entry.originalPath) continue;
                    if (idByPath.has(p)) continue;
                    const existingIds = new Set(elementsByLocalName(opf, 'item').map(it => it.getAttribute('id')));
                    let id = `split-${existingIds.size + 1}`;
                    let suffix = 1;
                    while (existingIds.has(id)) { id = `split-${existingIds.size + 1}-${suffix++}`; }
                    const item = opf.createElementNS(manifestEl.namespaceURI, 'item');
                    item.setAttribute('id', id);
                    item.setAttribute('href', relativeEpubPath(this.opfPath, p));
                    item.setAttribute('media-type', 'application/xhtml+xml');
                    manifestEl.appendChild(item);
                    idByPath.set(p, id);
                    pathById.set(id, p);
                }
            }

            // Rebuild spine.
            for (const ir of [...elementsByLocalName(spineEl, 'itemref')]) spineEl.removeChild(ir);
            for (const entry of newSpineEntries) {
                if (!entry.split) {
                    const ir = opf.createElementNS(spineEl.namespaceURI, 'itemref');
                    ir.setAttribute('idref', entry.idref);
                    spineEl.appendChild(ir);
                    continue;
                }
                for (const p of entry.newPaths) {
                    const id = idByPath.get(p);
                    const ir = opf.createElementNS(spineEl.namespaceURI, 'itemref');
                    ir.setAttribute('idref', id);
                    spineEl.appendChild(ir);
                }
            }

            this.files[this.opfPath] = new XMLSerializer().serializeToString(opf);
        } catch (e) {
            console.error('Chapter splitting failed:', e);
            this.addOptimization('opt_split_warning', 'warning');
            return;
        }

        if (createdFiles > 0) {
            this.addOptimization('opt_split_applied', 'applied', createdFiles);
        } else {
            this.addOptimization('opt_split_verified', 'verified');
        }
    }

    optimizePageFlip() {
        if (!this.opfPath || !(this.opfPath in this.files)) {
            this.addOptimization('opt_page_flip_warning', 'warning');
            return;
        }
        const parser = new DOMParser();
        const opf = parser.parseFromString(this.files[this.opfPath], 'text/xml');
        if (firstByLocalName(opf, 'parsererror')) {
            this.addOptimization('opt_page_flip_warning', 'warning');
            return;
        }

        // Locate a navigation document to reference.
        let navPath = null;
        for (const item of elementsByLocalName(opf, 'item')) {
            const props = (item.getAttribute('properties') || '').split(/\s+/);
            if (props.includes('nav')) {
                navPath = resolveEpubPath(this.opfPath, item.getAttribute('href') || '');
                break;
            }
        }
        if (!navPath) {
            // Fall back to an NCX toc.
            for (const item of elementsByLocalName(opf, 'item')) {
                if (item.getAttribute('media-type') === 'application/x-dtbncx+xml') {
                    navPath = resolveEpubPath(this.opfPath, item.getAttribute('href') || '');
                    break;
                }
            }
        }

        const existingGuide = firstByLocalName(opf, 'guide');
        const existingTocRef = existingGuide
            ? elementsByLocalName(existingGuide, 'reference').find(ref => ref.getAttribute('type') === 'toc')
            : null;

        if (existingTocRef) {
            this.addOptimization('opt_page_flip_verified', 'verified');
            return;
        }

        if (!navPath) {
            this.addOptimization('opt_page_flip_warning', 'warning');
            return;
        }

        const guide = existingGuide || opf.createElementNS(opf.documentElement.namespaceURI, 'guide');
        if (!existingGuide) opf.documentElement.appendChild(guide);
        const reference = opf.createElementNS(opf.documentElement.namespaceURI, 'reference');
        reference.setAttribute('type', 'toc');
        reference.setAttribute('title', 'Table of Contents');
        reference.setAttribute('href', relativeEpubPath(this.opfPath, navPath));
        guide.appendChild(reference);
        this.files[this.opfPath] = new XMLSerializer().serializeToString(opf);
        this.addOptimization('opt_page_flip_applied', 'applied');
    }

    runA11yAssistant() {
        const parser = new DOMParser();
        let count = 0;
        for (const f in this.files) {
            if (/\.(?:html?|xhtml)$/i.test(f)) {
                const doc = parser.parseFromString(this.files[f], 'text/html');
                count += doc.querySelectorAll('img:not([alt])').length;
            }
        }
        if (count) this.addOptimization('opt_a11y_warning', 'warning', count);
        else this.addOptimization('opt_a11y_verified', 'verified');
    }

    async compressImages(options = {}) {
        const recompress = options.recompress !== false;
        let count = 0;
        let failed = 0;
        if (recompress) {
            for (const f in this.binary_files) {
                if (!f.match(/\.(jpe?g|png|webp)$/i)) continue;
                if (this.binary_files[f].length <= 1024 * 500) continue;
                try {
                    const type = sniffImageMimeType(this.binary_files[f]) || (f.toLowerCase().endsWith('.png') ? 'image/png' : (f.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/jpeg'));
                    const original = this.binary_files[f];
                    const compressed = await performCompression(new Blob([original], { type }));
                    if (compressed.length < original.length) {
                        this.binary_files[f] = compressed;
                        count++;
                    }
                } catch (e) {
                    console.error('Compression failed:', f, e);
                    failed++;
                }
            }
        }
        if (count) this.addOptimization('opt_images_applied', 'applied', count);
        if (failed) this.addOptimization('opt_images_failed', 'warning', failed);
        if (!count && !failed) this.addOptimization('opt_images_verified', 'verified');
    }

    preserveFonts() {
        let count = 0;
        const fontExts = ['.ttf', '.otf', '.woff', '.woff2'];
        for (const f in this.binary_files) {
            if (fontExts.some(ext => f.toLowerCase().endsWith(ext))) {
                count++;
            }
        }
        if (count) this.addOptimization('opt_fonts_skipped', 'skipped', count);
        else this.addOptimization('opt_fonts_verified', 'verified');
    }

    getSpineFiles() {
        if (!this.opfPath || !(this.opfPath in this.files)) return [];
        const opf = new DOMParser().parseFromString(this.files[this.opfPath], 'text/xml');
        if (firstByLocalName(opf, 'parsererror')) return [];
        const manifest = new Map();
        for (const item of elementsByLocalName(opf, 'item')) {
            manifest.set(item.getAttribute('id'), resolveEpubPath(this.opfPath, item.getAttribute('href') || ''));
        }
        const spine = elementsByLocalName(opf, 'spine')[0];
        if (!spine) return [];
        const paths = [];
        for (const itemref of elementsByLocalName(spine, 'itemref')) {
            if (itemref.getAttribute('linear') === 'no') continue;
            const path = manifest.get(itemref.getAttribute('idref'));
            if (path && (this.files[path] !== undefined) && /\.(?:html?|xhtml)$/i.test(path) && !paths.includes(path)) paths.push(path);
        }
        return paths;
    }

    async writeEPUB() {
        if (this.files.mimetype?.trim() !== 'application/epub+zip') {
            throw new Error('Cannot create EPUB: required mimetype entry is missing or invalid');
        }
        const blobWriter = new zip.BlobWriter('application/epub+zip');
        const writer = new zip.ZipWriter(blobWriter, { extendedTimestamp: false });

        if ('mimetype' in this.files) {
            await writer.add('mimetype', new zip.TextReader('application/epub+zip'), { level: 0 });
        }
        for (const f in this.files) {
            if (f !== 'mimetype') await writer.add(f, new zip.TextReader(this.files[f]));
        }
        for (const f in this.binary_files) {
            await writer.add(f, new zip.Uint8ArrayReader(this.binary_files[f]));
        }
        await writer.close();
        return blobWriter.getData();
    }

    async updateCover(uint8, type, options = {}) {
        const mediaType = sniffImageMimeType(uint8);
        if (!mediaType) throw new Error('Cover image data must be a valid JPEG, PNG, or WebP');
        if (type && type !== mediaType) throw new Error('Cover image type does not match its file contents');

        let coverBytes = uint8;
        if (options.recompress) {
            try {
                const compressed = await performCompression(new Blob([uint8], { type: mediaType }));
                if (compressed.length < uint8.length) coverBytes = compressed;
            } catch (e) {
                console.error('Cover compression failed:', e);
            }
        }
        if (!this.opfPath || !(this.opfPath in this.files)) throw new Error('Cannot update cover: EPUB package document is missing');

        const opf = new DOMParser().parseFromString(this.files[this.opfPath], 'text/xml');
        if (firstByLocalName(opf, 'parsererror')) throw new Error('Cannot update cover: package document is not valid XML');
        const manifest = ensurePackageChild(opf, 'manifest');
        const metadata = ensurePackageChild(opf, 'metadata');

        let coverItem = elementsByLocalName(opf, 'item')
            .find(item => item.getAttribute('properties')?.split(/\s+/).includes('cover-image'));
        if (!coverItem) {
            const coverMeta = elementsByLocalName(metadata, 'meta').find(meta => meta.getAttribute('name') === 'cover');
            const coverId = coverMeta?.getAttribute('content');
            if (coverId) coverItem = elementsByLocalName(opf, 'item').find(item => item.getAttribute('id') === coverId);
        }

        const extension = mediaType === 'image/png' ? '.png' : (mediaType === 'image/webp' ? '.webp' : '.jpg');
        let itemId;
        let coverFile;
        if (coverItem) {
            itemId = coverItem.getAttribute('id');
            if (!itemId) {
                itemId = 'cover-image';
                let suffix = 1;
                while (elementsByLocalName(opf, 'item').some(item => item.getAttribute('id') === itemId)) {
                    itemId = `cover-image-${suffix++}`;
                }
                coverItem.setAttribute('id', itemId);
            }
            const oldFile = resolveEpubPath(this.opfPath, coverItem.getAttribute('href') || '');
            const oldExtension = oldFile.match(/\.[^.]+$/)?.[0].toLowerCase();
            coverFile = oldExtension === extension ? oldFile : normalizeEpubPath(oldFile.replace(/\.[^.]+$/, '') + extension);
            coverItem.setAttribute('href', relativeEpubPath(this.opfPath, coverFile));
            coverItem.setAttribute('media-type', mediaType);
            const properties = new Set((coverItem.getAttribute('properties') || '').split(/\s+/).filter(Boolean));
            properties.add('cover-image');
            coverItem.setAttribute('properties', [...properties].join(' '));
        } else {
            const opfDir = this.opfPath.includes('/') ? this.opfPath.slice(0, this.opfPath.lastIndexOf('/') + 1) : '';
            coverFile = normalizeEpubPath(`${opfDir}cover${extension}`);
            let suffix = 1;
            while (this.binary_files[coverFile] || this.files[coverFile]) {
                coverFile = normalizeEpubPath(`${opfDir}cover-${suffix++}${extension}`);
            }
            itemId = 'cover-image';
            let idSuffix = 1;
            while (elementsByLocalName(opf, 'item').some(item => item.getAttribute('id') === itemId)) {
                itemId = `cover-image-${idSuffix++}`;
            }
            coverItem = opf.createElementNS(manifest.namespaceURI, 'item');
            coverItem.setAttribute('id', itemId);
            coverItem.setAttribute('properties', 'cover-image');
            coverItem.setAttribute('href', relativeEpubPath(this.opfPath, coverFile));
            coverItem.setAttribute('media-type', mediaType);
            manifest.appendChild(coverItem);
        }

        let coverMeta = elementsByLocalName(metadata, 'meta').find(meta => meta.getAttribute('name') === 'cover');
        if (!coverMeta) {
            coverMeta = opf.createElementNS(metadata.namespaceURI, 'meta');
            coverMeta.setAttribute('name', 'cover');
            metadata.appendChild(coverMeta);
        }
        if (coverMeta) coverMeta.setAttribute('content', itemId);
        this.binary_files[coverFile] = coverBytes;
        this.files[this.opfPath] = new XMLSerializer().serializeToString(opf);
        this.findCover();
        this.addOptimization('opt_cover_applied', 'applied');
    }
}
