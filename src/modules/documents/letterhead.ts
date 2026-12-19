import { join } from 'node:path';
import { createPdfDocument } from './pdf-document';
import { LOGO_BLUE, LOGO_LETTERS, LOGO_MARK } from '../invoice/pdf/logo';

// Share the approved invoice artwork and the fonts copied by nest-cli.json.
const fonts = join(__dirname, '../invoice/pdf/fonts');
const ink = '#142239';
const muted = '#50617a';
const deepBlue = '#0658af';
const rule = '#d8e2f0';
const left = 52;
const top = 91;
const bottom = 72;
const valueX = left + 137;

export class Letterhead {
  protected readonly doc: ReturnType<typeof createPdfDocument>;
  protected readonly width: number;
  private page = 0;
  private sectionNumber = 0;

  constructor(
    private title: string,
    private category: string,
  ) {
    const doc = createPdfDocument({
      size: 'A4',
      margins: { left, right: left, top, bottom },
      info: { Title: title, Author: 'WebLaud LLC', Creator: 'WebLaud' },
    });
    this.doc = doc;
    this.width = doc.page.width - left * 2;
    doc.registerFont('body', join(fonts, 'Carlito-Regular.ttf'));
    doc.registerFont('bold', join(fonts, 'Carlito-Bold.ttf'));
    this.frame();
    doc.on('pageAdded', () => this.frame());
  }

  private font(size: number, bold = false, color = ink) {
    return this.doc
      .font(bold ? 'bold' : 'body')
      .fontSize(size)
      .fillColor(color);
  }

  private logo(x: number, y: number, scale: number, full: boolean) {
    this.doc
      .save()
      .translate(x - 15.2 * scale, y)
      .scale(scale);
    for (const shape of full ? [...LOGO_MARK, ...LOGO_LETTERS] : LOGO_MARK)
      this.doc.path(shape).fill(LOGO_BLUE);
    this.doc.restore();
  }

  private line(y: number, color = rule) {
    this.doc.rect(left, y, this.width, 0.7).fill(color);
  }

  private frame() {
    const d = this.doc;
    const page = ++this.page;
    const right = left + this.width;
    const footer = d.page.height - 53;
    this.logo(left, 31, 0.255, true);
    const head = page === 1 ? this.category : this.title + '  /  Continued';
    const h = this.font(10, true, muted);
    h.text(head, right - h.widthOfString(head), 44, { lineBreak: false });
    this.line(69);
    this.line(footer, LOGO_BLUE);
    this.logo(left, footer + 6, 0.15, false);
    this.font(9, false, muted).text(
      'WebLaud LLC   /   weblaud.com',
      left + 26,
      footer + 10,
      { lineBreak: false },
    );
    const label = 'Confidential   /   Page ' + page;
    d.text(label, right - d.widthOfString(label), footer + 10, {
      lineBreak: false,
    });
    d.x = left;
    d.y = top;
  }

  private room(height: number) {
    if (this.doc.y + height > this.doc.page.height - bottom) this.doc.addPage();
  }

  heading(subtitle: string, amount?: { label: string; value: string }) {
    const d = this.doc;
    const width = this.width - (amount ? 225 : 0);
    this.font(25, true).text(this.title, left, top, { width });
    this.font(12, true, deepBlue).text(subtitle, left, d.y + 5, { width });
    const end = d.y;
    if (amount) {
      const x = left + this.width - 209;
      d.rect(x, 69, 209, 82).fill(LOGO_BLUE);
      const opts = { width: 177, align: 'right' as const };
      this.font(10, true, '#ffffff').text(amount.label, x + 16, 84, opts);
      const size =
        24 * Math.min(1, 177 / this.font(24, true).widthOfString(amount.value));
      this.font(size, true, '#ffffff').text(amount.value, x + 16, 105, opts);
    }
    d.y = Math.max(end + 10, amount ? 161 : 0);
  }

  section(label: string, minHeight = 62) {
    this.room(minHeight);
    const y = this.doc.y + 14;
    const number = String(++this.sectionNumber).padStart(2, '0');
    this.font(14, true, LOGO_BLUE).text(number, left, y, { lineBreak: false });
    this.font(14, true).text(label, left + 24, y, { lineBreak: false });
    this.line(y + 21, LOGO_BLUE);
    this.doc.y = y + 27;
  }

  row(
    label: string,
    value: string | [string, string],
    options: { small?: boolean; money?: boolean; bold?: boolean } = {},
  ) {
    const d = this.doc;
    const size = options.small ? 9 : 11;
    const cells = typeof value === 'string' ? [value] : value;
    const step = (this.width - (valueX - left) + 12) / cells.length;
    const style = {
      width: step - 12,
      lineGap: 1,
      align: options.money ? ('right' as const) : ('left' as const),
    };
    const height = Math.max(
      ...cells.map((cell) =>
        this.font(size, options.bold).heightOfString(cell, style),
      ),
    );
    // Very long device headers need a full-width continuation instead of
    // letting one signer flow across the other signer's page break.
    if (cells.length > 1 && height > d.page.height - top - bottom - 10) {
      this.row(label + ' (client)', cells[0], options);
      this.row(label + ' (WebLaud)', cells[1], options);
      return;
    }
    this.room(Math.max(14, height) + 8);
    const y = d.y;
    this.font(10, true, muted).text(label, left, y + 4, { lineBreak: false });
    for (const [i, cell] of cells.entries()) {
      this.font(size, options.bold, options.small ? muted : ink).text(
        cell,
        valueX + step * i,
        y + 4,
        style,
      );
    }
    d.y = cells.length === 1 ? d.y + 4 : y + height + 8;
    this.line(d.y);
  }

  signatures(...drawings: (string | undefined)[]) {
    const d = this.doc;
    const images = drawings.map((data) => {
      if (!data?.startsWith('data:image/')) return null;
      try {
        return d.openImage(Buffer.from(data.split(',')[1] ?? '', 'base64'));
      } catch {
        // A malformed drawing must not obscure the stored typed signature.
        return null;
      }
    });
    if (!images.some(Boolean)) return;
    this.room(52);
    const y = d.y;
    const step = (this.width - (valueX - left) + 12) / drawings.length;
    for (const [i, image] of images.entries()) {
      if (image)
        d.image(image, valueX + step * i, y + 5, {
          fit: [Math.min(step - 12, 174), 42],
        });
    }
    d.y = y + 52;
  }

  note(text: string) {
    const style = { width: this.width, lineGap: 2 };
    this.room(15 + this.font(10).heightOfString(text, style));
    this.font(10, false, muted).text(text, left, this.doc.y + 14, style);
  }

  async finish(): Promise<Buffer> {
    const chunks: Buffer[] = [];
    this.doc.end();
    for await (const chunk of this.doc) chunks.push(chunk);
    return Buffer.concat(chunks);
  }
}
