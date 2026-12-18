import type PDFDocument from 'pdfkit';

// PDFKit 0.17 accepts an already decoded image. Its published declarations
// only cover the buffer/string overload. Letterhead decodes each signature
// once so malformed drawings don't reserve space on the certificate.
type DecodedImage = {
  width: number;
  height: number;
  embed(document: PDFKit.PDFDocument): void;
};
type RenderDocument = PDFKit.PDFDocument & {
  openImage(source: Buffer): DecodedImage;
  image(
    source: DecodedImage,
    x: number,
    y: number,
    options: PDFKit.Mixins.ImageOption,
  ): PDFKit.PDFDocument;
};

// Both renderers are synchronous. Load the font and PDF engine on the first
// document request, then let Node's module cache serve subsequent renders.
export function createPdfDocument(
  options: ConstructorParameters<typeof PDFDocument>[0],
) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const PdfKit = require('pdfkit') as typeof PDFDocument;
  return new PdfKit(options) as RenderDocument;
}
