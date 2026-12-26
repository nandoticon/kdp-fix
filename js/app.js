import { EPUBBook, SUPPORTED_LANGUAGES } from './epub-engine.js';
import { I18N } from './constants.js';
import { buildConversionErrorCard, buildConvertedFileCard, buildErrorCard as renderErrorCard, buildOutputCard, refreshIcons, setModalState, setStatus as updateStatus, trapModalTab } from './ui.js';
import { makePreviewDocument } from './preview.js';
import { simplifyLanguage } from './utils.js';
import { isConverterAvailable, showConverterAvailability } from './converter-availability.js';

function readStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage may be unavailable in restricted browsing contexts.
  }
}

const savedLang = readStorage('kdp_lang');
let currentLang = ['en', 'pt', 'es', 'fr', 'de'].includes(savedLang) ? savedLang : 'en';
let epubInstances = [];
let filenames = [];
let dlfilenames = [];
let resultCards = [];
let convertedFiles = [];
let currentEditIdx = null;
let currentReaderIdx = null;
let readerSpineFiles = [];
let readerChapterIndex = 0;
let processingRun = 0;
let isProcessing = false;
let isDownloadingAll = false;
let converterAvailable = false;
const MAX_CONVERSION_BATCH = 5;

function requestPersistentStorage() {
  if (navigator.storage && typeof navigator.storage.persist === 'function') {
    navigator.storage.persist().catch(() => {});
  }
}

/** @param {string} id */
function getById(id) {
  return /** @type {any} */ (document.getElementById(id));
}

const outputDiv = getById('output');
const mainStatusDiv = getById('main_status');
const fileInput = getById('file');
const dropZone = getById('drop-zone');
const resultsToolbar = getById('results-toolbar');
const btnDlAll = getById('btnDlAll');
const btnClearResults = getById('btnClearResults');
const bulkEditContainer = getById('bulk-edit-container');
const processingMode = getById('processing-mode');
const conversionOptions = getById('conversion-options');

function t(key, n, errors, total) {
  let text = I18N[currentLang][key] || I18N.en[key] || key;
  if (n !== undefined) text = text.replaceAll('{n}', n);
  if (errors !== undefined) text = text.replaceAll('{errors}', errors);
  if (total !== undefined) text = text.replaceAll('{total}', total);
  return text;
}

function setStatus(message, state = 'info') {
  updateStatus(mainStatusDiv, message, state);
}

function buildOutputHTML(idx) {
  return buildOutputCard({
    epub: epubInstances[idx],
    filename: filenames[idx],
    t,
    onCoverChange: file => handleCoverChange(idx, file),
    onEdit: () => openEditor(idx),
    onPreview: () => openReader(idx),
    onDownload: () => downloadEpub(idx)
  });
}

function applyI18N() {
  document.querySelectorAll('[data-i18n]').forEach(el => {
    el.textContent = t(el.getAttribute('data-i18n'));
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
    el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria-label')));
  });
  document.querySelectorAll('[data-i18n-title]').forEach(el => {
    el.setAttribute('title', t(el.getAttribute('data-i18n-title')));
  });
}

function updateProcessingMode() {
  const converting = processingMode.value === 'convert';
  conversionOptions.hidden = !converting;
  fileInput.accept = converting ? '.epub,.mobi,.azw3' : '.epub';
  dropZone.querySelector('p').textContent = t(converting ? 'convert_upload' : 'upload');
}

async function handleFiles(files) {
  if (processingMode.value === 'convert') {
    await handleConversionFiles(files);
    return;
  }
  const rawFiles = Array.from(files || []);
  const fileArray = rawFiles.filter(file => /\.epub$/i.test(file.name));
  if (!fileArray.length || isProcessing || isDownloadingAll) return;

  isProcessing = true;
  const run = ++processingRun;
  dropZone.setAttribute('aria-disabled', 'true');
  closeMetadataModal();
  closeReaderModal();
  epubInstances.forEach(epub => {
    if (epub.coverUrl) URL.revokeObjectURL(epub.coverUrl);
  });
  convertedFiles.forEach(url => URL.revokeObjectURL(url));
  convertedFiles = [];
  setStatus(t('processing'), 'processing');
  outputDiv.replaceChildren();
  resultsToolbar.style.display = 'none';
  btnDlAll.style.display = 'none';
  btnClearResults.style.display = 'none';
  bulkEditContainer.style.display = 'none';
  epubInstances = [];
  filenames = [];
  dlfilenames = [];
  resultCards = [];

  const startTime = performance.now();
  const results = new Array(fileArray.length);
  let nextFile = 0;
  let completedFiles = 0;
  const processNextFile = async () => {
    while (nextFile < fileArray.length) {
      const index = nextFile++;
      const file = fileArray[index];
      let epub;
      try {
        epub = new EPUBBook();
        await epub.readEPUB(file);
        epub.parseMetadata();
        epub.findCover();
        await epub.runAllOptimizations();
        results[index] = { epub, name: file.name, error: null };
        completedFiles++;
        setStatus(t('processing_progress', completedFiles, undefined, fileArray.length), 'processing');
      } catch (error) {
        console.error('Error processing:', file.name, error);
        if (epub?.coverUrl) URL.revokeObjectURL(epub.coverUrl);
        results[index] = { epub: null, name: file.name, error: error.message };
        completedFiles++;
        setStatus(t('processing_progress', completedFiles, undefined, fileArray.length), 'processing');
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(2, fileArray.length) }, processNextFile));
  } catch (error) {
    console.error('Batch processing failed:', error);
    setStatus(`${t('err_processing')}: ${error.message}`, 'error');
    return;
  } finally {
    isProcessing = false;
    fileInput.disabled = false;
    dropZone.removeAttribute('aria-disabled');
  }
  if (run !== processingRun) {
    results.forEach(result => {
      if (result.epub?.coverUrl) URL.revokeObjectURL(result.epub.coverUrl);
    });
    return;
  }

  results.forEach(result => {
    if (!result.epub) {
      outputDiv.appendChild(renderErrorCard(result.name, result.error, t));
      return;
    }
    const idx = epubInstances.length;
    epubInstances.push(result.epub);
    filenames.push(result.name);
    dlfilenames.push(result.name);
    const card = buildOutputHTML(idx);
    resultCards.push(card);
    outputDiv.appendChild(card);
  });
  refreshIcons();

  const failedCount = results.filter(result => !result.epub).length;
  const successCount = epubInstances.length;
  setStatus(failedCount ? t('done_with_errors', fileArray.length, failedCount) : t('done'), failedCount ? 'warning' : 'success');
  if (successCount > 1) {
    btnDlAll.style.display = 'flex';
  }
  if (successCount > 1) {
    bulkEditContainer.style.display = 'block';
  }
  if (results.length) {
    resultsToolbar.style.display = 'flex';
    btnClearResults.style.display = 'inline-flex';
  }
  requestPersistentStorage();
  console.log(`Processed ${fileArray.length} files in ${(performance.now() - startTime).toFixed(2)}ms`);
}

function filenameFromResponse(response, originalName, target) {
  const disposition = response.headers.get('Content-Disposition') || '';
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      // Use a safe fallback when the response filename is malformed.
    }
  }
  return `${originalName.replace(/\.[^.]+$/, '')}.${target}`;
}

async function convertFile(file, target) {
  const endpoint = new URL('/api/converter/convert', window.location.origin);
  endpoint.searchParams.set('target', target);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 210_000);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Source-Filename': encodeURIComponent(file.name)
      },
      body: file,
      cache: 'no-store',
      signal: controller.signal
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || t('conversion_failed'));
    }
    return {
      name: filenameFromResponse(response, file.name, target),
      blob: await response.blob()
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function handleConversionFiles(files) {
  const selectedFiles = Array.from(files);
  const unsupportedFiles = selectedFiles.filter(file => !/\.(epub|mobi|azw3)$/i.test(file.name));
  if (!selectedFiles.length) return;
  if (isProcessing || isDownloadingAll) return;
  if (unsupportedFiles.length) {
    setStatus(t('conversion_unsupported_files', unsupportedFiles.length), 'error');
    return;
  }
  const fileArray = selectedFiles;
  if (fileArray.length > MAX_CONVERSION_BATCH) {
    setStatus(t('conversion_batch_too_large'), 'error');
    return;
  }
  if (fileArray.some(file => file.size > 4 * 1024 * 1024)) {
    setStatus(t('conversion_file_too_large'), 'error');
    return;
  }

  isProcessing = true;
  const run = ++processingRun;
  const target = getById('conversion-target').value;
  processingMode.disabled = true;
  getById('conversion-target').disabled = true;
  dropZone.setAttribute('aria-disabled', 'true');
  let failureCount = 0;
  try {
    if (!converterAvailable) {
      converterAvailable = await isConverterAvailable();
      const statusElement = getById('conversion-status');
      statusElement.hidden = converterAvailable;
      if (!converterAvailable) {
        statusElement.querySelector('[data-converter-message]').textContent = t('conversion_unavailable');
        setStatus(t('conversion_unavailable_action'), 'error');
        return;
      }
    }

    closeMetadataModal();
    closeReaderModal();
    epubInstances.forEach(epub => {
      if (epub.coverUrl) URL.revokeObjectURL(epub.coverUrl);
    });
    convertedFiles.forEach(url => URL.revokeObjectURL(url));
    epubInstances = [];
    filenames = [];
    dlfilenames = [];
    resultCards = [];
    convertedFiles = [];
    outputDiv.replaceChildren();
    resultsToolbar.style.display = 'none';
    btnDlAll.style.display = 'none';
    btnClearResults.style.display = 'none';
    bulkEditContainer.style.display = 'none';
    setStatus(t('processing'), 'processing');

    for (let index = 0; index < fileArray.length; index++) {
      const file = fileArray[index];
      setStatus(t('conversion_processing', index + 1, undefined, fileArray.length));
      try {
        const sourceFormat = file.name.split('.').pop().toLowerCase();
        if (sourceFormat === target) throw new Error(t('conversion_same_format'));
        const converted = await convertFile(file, target);
        if (run !== processingRun) return;
        const url = URL.createObjectURL(converted.blob);
        convertedFiles.push(url);
        const card = buildConvertedFileCard({ filename: converted.name, downloadUrl: url, t });
        outputDiv.appendChild(card);
      } catch (error) {
        console.error('E-book conversion failed:', file.name, error);
        failureCount++;
        outputDiv.appendChild(buildConversionErrorCard(file.name, error.message || t('conversion_failed')));
      }
    }
    setStatus(failureCount ? t('done_with_errors', fileArray.length, failureCount) : t('conversion_complete'), failureCount ? 'warning' : 'success');
    requestPersistentStorage();
    resultsToolbar.style.display = 'flex';
    btnClearResults.style.display = 'inline-flex';
    if (convertedFiles.length > 1) btnDlAll.style.display = 'flex';
  } catch (error) {
    console.error('Conversion batch failed:', error);
    setStatus(`${t('conversion_failed')}: ${error.message}`, 'error');
  } finally {
    isProcessing = false;
    processingMode.disabled = false;
    getById('conversion-target').disabled = false;
    dropZone.removeAttribute('aria-disabled');
    refreshIcons();
  }
}

function clearResults() {
  if (isProcessing || isDownloadingAll) return;
  closeMetadataModal();
  closeReaderModal();
  epubInstances.forEach(epub => {
    if (epub.coverUrl) URL.revokeObjectURL(epub.coverUrl);
  });
  convertedFiles.forEach(url => URL.revokeObjectURL(url));
  epubInstances = [];
  convertedFiles = [];
  filenames = [];
  dlfilenames = [];
  resultCards = [];
  getById('bulk-title').value = '';
  getById('bulk-author').value = '';
  getById('bulk-series').value = '';
  getById('bulk-language').value = '';
  outputDiv.replaceChildren();
  resultsToolbar.style.display = 'none';
  btnDlAll.style.display = 'none';
  btnClearResults.style.display = 'none';
  bulkEditContainer.style.display = 'none';
  setStatus(t('results_cleared'), 'success');
}

async function downloadEpub(idx) {
  const epub = epubInstances[idx];
  const filename = dlfilenames[idx];
  if (!epub || !filename) return;
  try {
    const blob = await epub.writeEPUB();
    saveAs(blob, filename);
  } catch (error) {
    console.error('EPUB download failed:', error);
    setStatus(`${t('err_download')}: ${error.message}`, 'error');
  }
}

function openEditor(idx) {
  currentEditIdx = idx;
  const metadata = epubInstances[idx].metadata;
  getById('edit-title').value = metadata.title || '';
  getById('edit-author').value = metadata.author || '';
  getById('edit-series').value = metadata.series || '';
  const languageSelect = getById('edit-language');
  const currentLanguage = (metadata.language || '').trim();
  const base = simplifyLanguage(currentLanguage);
  languageSelect.replaceChildren();
  const noneOption = document.createElement('option');
  noneOption.value = '';
  noneOption.textContent = t('lang_none') || '—';
  languageSelect.appendChild(noneOption);
  for (const code of SUPPORTED_LANGUAGES) {
    const option = document.createElement('option');
    option.value = code;
    option.textContent = code;
    languageSelect.appendChild(option);
  }
  if (currentLanguage && !SUPPORTED_LANGUAGES.includes(currentLanguage)) {
    const custom = document.createElement('option');
    custom.value = currentLanguage;
    custom.textContent = currentLanguage;
    languageSelect.appendChild(custom);
  }
  languageSelect.value = SUPPORTED_LANGUAGES.includes(currentLanguage)
    ? currentLanguage
    : (SUPPORTED_LANGUAGES.includes(base) ? base : currentLanguage);
  getById('edit-description').value = metadata.description || '';
  getById('edit-publisher').value = metadata.publisher || '';
  getById('edit-rights').value = metadata.rights || '';
  getById('edit-date').value = metadata.date || '';
  setModalState('modal-metadata', true);
}

function closeMetadataModal() {
  setModalState('modal-metadata', false);
  currentEditIdx = null;
}

function saveMetadataChanges() {
  if (currentEditIdx === null) return;
  const epub = epubInstances[currentEditIdx];
  try {
    epub.updateMetadata({
      title: getById('edit-title').value,
      author: getById('edit-author').value,
      series: getById('edit-series').value,
      language: getById('edit-language').value,
      description: getById('edit-description').value,
      publisher: getById('edit-publisher').value,
      rights: getById('edit-rights').value,
      date: getById('edit-date').value
    });
    const idx = currentEditIdx;
    const card = buildOutputHTML(idx);
    resultCards[idx].replaceWith(card);
    resultCards[idx] = card;
    refreshIcons();
    closeMetadataModal();
  } catch (error) {
    console.error('Metadata update failed:', error);
    setStatus(`${t('err_metadata')}: ${error.message}`, 'error');
  }
}

function renderReaderChapter() {
  const epub = epubInstances[currentReaderIdx];
  const chapterPath = readerSpineFiles[readerChapterIndex];
  if (!chapterPath) return;
  const frame = getById('reader-frame');
  const previewDocument = makePreviewDocument(epub, chapterPath);
  frame.srcdoc = previewDocument;
  const label = getById('reader-chapter-label');
  if (label) label.textContent = t('chapter_label', readerChapterIndex + 1, undefined, readerSpineFiles.length);
  const prev = getById('reader-prev');
  const next = getById('reader-next');
  if (prev) prev.disabled = readerChapterIndex <= 0;
  if (next) next.disabled = readerChapterIndex >= readerSpineFiles.length - 1;
}

function openReader(idx) {
  const epub = epubInstances[idx];
  const spineFiles = epub.getSpineFiles();
  if (!spineFiles.length) {
    setStatus(t('err_no_preview'), 'error');
    return;
  }
  currentReaderIdx = idx;
  readerSpineFiles = spineFiles;
  readerChapterIndex = 0;
  setModalState('modal-reader', true);
  renderReaderChapter();
}

function closeReaderModal() {
  setModalState('modal-reader', false);
  getById('reader-frame').srcdoc = '';
  currentReaderIdx = null;
  readerSpineFiles = [];
  readerChapterIndex = 0;
}

async function handleCoverChange(idx, file) {
  const epub = epubInstances[idx];
  if (!file || !epub) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (epubInstances[idx] !== epub) return;
    await epub.updateCover(bytes, file.type);
    if (epubInstances[idx] !== epub || !resultCards[idx]) return;
    const card = buildOutputHTML(idx);
    resultCards[idx].replaceWith(card);
    resultCards[idx] = card;
    refreshIcons();
  } catch (error) {
    if (epubInstances[idx] !== epub) return;
    console.error('Cover update failed:', error);
    setStatus(`${t('err_cover')}: ${error.message}`, 'error');
  }
}

function applyBulkMetadata() {
  const title = getById('bulk-title').value.trim();
  const author = getById('bulk-author').value.trim();
  const series = getById('bulk-series').value.trim();
  const language = getById('bulk-language').value.trim();
  if (!title && !author && !series && !language) return;

  const applyTemplate = (value, idx) => value.replace(/\{n\}/g, String(idx + 1));

  try {
    epubInstances.forEach((epub, idx) => {
      const updates = {};
      if (title) updates.title = applyTemplate(title, idx);
      if (author) updates.author = applyTemplate(author, idx);
      if (series) updates.series = applyTemplate(series, idx);
      if (language) updates.language = language;
      epub.updateMetadata(updates);
      const card = buildOutputHTML(idx);
      resultCards[idx].replaceWith(card);
      resultCards[idx] = card;
      refreshIcons();
    });
    setStatus(t('bulk_meta_applied', epubInstances.length), 'success');
  } catch (error) {
    console.error('Bulk metadata update failed:', error);
    setStatus(`${t('err_metadata')}: ${error.message}`, 'error');
  }
}

fileInput.addEventListener('change', async () => {
  const selectedFiles = fileInput.files;
  await handleFiles(selectedFiles);
  fileInput.value = '';
});

processingMode.addEventListener('change', () => {
  updateProcessingMode();
});

dropZone.addEventListener('dragover', event => {
  event.preventDefault();
  dropZone.classList.add('drag-over');
});
['dragleave', 'dragend'].forEach(type => dropZone.addEventListener(type, () => dropZone.classList.remove('drag-over')));
dropZone.addEventListener('drop', event => {
  event.preventDefault();
  dropZone.classList.remove('drag-over');
  handleFiles(event.dataTransfer.files);
});

dropZone.addEventListener('click', () => {
  if (dropZone.getAttribute('aria-disabled') === 'true') return;
  fileInput.click();
});
dropZone.addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    if (dropZone.getAttribute('aria-disabled') === 'true') return;
    fileInput.click();
  }
});

getById('metadata-save').addEventListener('click', saveMetadataChanges);
getById('metadata-cancel').addEventListener('click', closeMetadataModal);
getById('reader-close').addEventListener('click', closeReaderModal);
getById('reader-prev').addEventListener('click', () => {
  if (readerChapterIndex > 0) { readerChapterIndex--; renderReaderChapter(); }
});
getById('reader-next').addEventListener('click', () => {
  if (readerChapterIndex < readerSpineFiles.length - 1) { readerChapterIndex++; renderReaderChapter(); }
});
getById('apply-bulk-metadata').addEventListener('click', applyBulkMetadata);
btnClearResults.addEventListener('click', clearResults);

btnDlAll.addEventListener('click', async () => {
  if (isDownloadingAll || isProcessing) return;
  isDownloadingAll = true;
  const label = btnDlAll.querySelector('[data-i18n="download_all"]');
  const oldText = label.textContent;
  label.textContent = t('preparing_zip');
  btnDlAll.disabled = true;
  btnDlAll.classList?.add('is-processing');
  btnClearResults.disabled = true;
  fileInput.disabled = true;
  dropZone.setAttribute('aria-disabled', 'true');
  try {
    const blobWriter = new zip.BlobWriter('application/zip');
    const writer = new zip.ZipWriter(blobWriter, { extendedTimestamp: false });
    const names = new Set();
    if (epubInstances.length) {
      for (let i = 0; i < epubInstances.length; i++) {
        const blob = await epubInstances[i].writeEPUB();
        let name = dlfilenames[i];
        let suffix = 1;
        while (names.has(name.toLowerCase())) {
          const dot = dlfilenames[i].lastIndexOf('.');
          name = dot > 0 ? `${dlfilenames[i].slice(0, dot)}-${suffix++}${dlfilenames[i].slice(dot)}` : `${dlfilenames[i]}-${suffix++}`;
        }
        names.add(name.toLowerCase());
        await writer.add(name, new zip.BlobReader(blob));
      }
    } else {
      for (let i = 0; i < convertedFiles.length; i++) {
        const response = await fetch(convertedFiles[i]);
        const blob = await response.blob();
        let name = `converted-${i + 1}`;
        const disposition = response.headers.get('Content-Disposition') || '';
        const match = disposition.match(/filename="?([^";]+)"?/i);
        if (match) name = match[1];
        let suffix = 1;
        while (names.has(name.toLowerCase())) {
          const dot = name.lastIndexOf('.');
          name = dot > 0 ? `${name.slice(0, dot)}-${suffix++}${name.slice(dot)}` : `${name}-${suffix++}`;
        }
        names.add(name.toLowerCase());
        await writer.add(name, new zip.BlobReader(blob));
      }
    }
    await writer.close();
    const zipName = epubInstances.length ? 'fixed-epubs.zip' : 'converted-files.zip';
    saveAs(await blobWriter.getData(), zipName);
  } catch (error) {
    console.error('Bulk download failed:', error);
    setStatus(`${t('err_download')}: ${error.message}`, 'error');
  } finally {
    label.textContent = oldText;
    btnDlAll.disabled = false;
    btnDlAll.classList?.remove('is-processing');
    btnClearResults.disabled = false;
    fileInput.disabled = false;
    dropZone.removeAttribute('aria-disabled');
    isDownloadingAll = false;
  }
});

let deferredInstallPrompt = null;
const isIosSafari = /iPad|iPhone|iPod/.test(navigator.userAgent) && !/** @type {any} */ (window).MSStream && !/** @type {any} */ (navigator).standalone;
const iosHint = getById('ios-install-hint');
if (isIosSafari && iosHint) iosHint.style.display = 'block';
const btnInstall = getById('btn-install');
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  if (btnInstall) btnInstall.style.display = 'inline-flex';
});
btnInstall?.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice.catch(() => {});
  deferredInstallPrompt = null;
  btnInstall.style.display = 'none';
});
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  if (btnInstall) btnInstall.style.display = 'none';
});

getById('lang-toggle').addEventListener('click', () => {
  currentLang = currentLang === 'en' ? 'pt' : currentLang === 'pt' ? 'es' : currentLang === 'es' ? 'fr' : currentLang === 'fr' ? 'de' : 'en';
  writeStorage('kdp_lang', currentLang);
  applyI18N();
  updateProcessingMode();
  resultCards.forEach((_, idx) => {
    const card = buildOutputHTML(idx);
    resultCards[idx].replaceWith(card);
    resultCards[idx] = card;
  });
  refreshIcons();
});

getById('theme-toggle').addEventListener('click', () => {
  document.body.classList.toggle('light-mode');
  const isLightMode = document.body.classList.contains('light-mode');
  writeStorage('kdp_theme', isLightMode ? 'light' : 'dark');
  const icon = document.createElement('i');
  icon.id = 'theme-icon';
  icon.setAttribute('data-lucide', isLightMode ? 'sun' : 'moon');
  icon.setAttribute('aria-hidden', 'true');
  getById('theme-toggle').replaceChildren(icon);
  refreshIcons();
});

document.addEventListener('keydown', event => {
  const activeModal = document.querySelector('.modal.active');
  if (activeModal) trapModalTab(activeModal.id, event);
  if (event.key === 'Escape') {
    closeMetadataModal();
    closeReaderModal();
  }
});

if (readStorage('kdp_theme') === 'light') {
  document.body.classList.add('light-mode');
  document.querySelector('#theme-toggle [data-lucide]').setAttribute('data-lucide', 'sun');
}
applyI18N();
updateProcessingMode();
refreshIcons();
window.__kdpReady = true;
void showConverterAvailability({
  t,
  refreshIcons,
  statusElement: getById('conversion-status')
}).then(available => {
  converterAvailable = available;
});
