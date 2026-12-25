declare const zip: any;
declare function saveAs(blob: Blob, name?: string): void;

interface Window {
  __kdpReady?: boolean;
  lucide?: {
    createIcons(): void;
  };
}
