import { join } from 'path';
import { createPdfDocument } from '../../documents/pdf-document';
import { InvoicePdfModel, LabelledValue } from './invoice-pdf.model';
import { LOGO_BLUE, LOGO_LETTERS, LOGO_MARK } from './logo';

/**
 * Draws the Weblaud invoice. The layout was measured from the approved design
 * (invoice WL-SN-002), which was laid out on a CSS pixel grid, so every number
 * here is a CSS px on an 816 × 1056 US Letter page and the whole page is
 * scaled by 0.75 to PDF points. All `y` values for text are baselines.
 */
const PX_TO_PT = 0.75;

/** Text margins, and the whole-pixel box edges just inside them. */
const LEFT = 81.6;
const RIGHT = 734.4;
const BOX_LEFT = 82;
const BOX_RIGHT = 734;
const BOX_WIDTH = BOX_RIGHT - BOX_LEFT;

/** Nothing but the footer goes below this line. */
const CONTENT_BOTTOM = 992;
const CONTINUED_TOP = 84;

const COLOR = {
  blue: LOGO_BLUE,
  black: '#111111',
  paleBlue: '#eef5ff',
  grey: '#6b7280',
  headRule: '#d9dde3',
  rowRule: '#e5e7eb',
  metaRule: '#d9e4f5',
  terms: '#444444',
  footer: '#555555',
  payNote: '#c9cdd4',
  white: '#ffffff',
};

// Resolved from this file, not process.cwd(), so it works from dist/ too —
// nest-cli.json copies the folder there (same approach as MailService).
const FONTS = {
  regular: join(__dirname, 'fonts', 'Carlito-Regular.ttf'),
  bold: join(__dirname, 'fonts', 'Carlito-Bold.ttf'),
};

interface TextStyle {
  size: number;
  color: string;
  bold?: boolean;
  /** Letter spacing in px. */
  spacing?: number;
  align?: 'left' | 'right' | 'center';
}

class InvoicePdfRenderer {
  readonly doc: ReturnType<typeof createPdfDocument>;
  private page = 0;
  private columns: ReturnType<InvoicePdfRenderer['measureColumns']>;

  constructor(private readonly model: InvoicePdfModel) {
    this.doc = createPdfDocument({
      size: 'LETTER',
      margin: 0,
      autoFirstPage: false,
      info: {
        Title: `Invoice ${model.number}`,
        Author: model.from[0] ?? '',
      },
    });
    this.doc.registerFont('regular', FONTS.regular);
    this.doc.registerFont('bold', FONTS.bold);
  }

  render() {
    this.startPage();
    let y = this.drawHeading();
    y = this.drawMeta(y);
    y = this.drawParties(y);
    y = this.drawItems(y);
    y = this.drawTotals(y);
    y = this.drawPayment(y);
    this.drawTerms(y);
    this.doc.end();
    return this.doc;
  }

  // ---- Drawing primitives ----

  private setFont({ size, bold }: TextStyle) {
    this.doc.font(bold ? 'bold' : 'regular').fontSize(size);
  }

  private width(value: string, style: TextStyle): number {
    this.setFont(style);
    return this.doc.widthOfString(value, {
      characterSpacing: style.spacing ?? 0,
    });
  }

  /** One line of text. `x` is the left edge, right edge or centre, depending on `align`. */
  private text(value: string, x: number, baseline: number, style: TextStyle) {
    if (!value) return;
    const width = this.width(value, style);
    const left =
      style.align === 'right'
        ? // CSS letter spacing also trails the last letter; the design has that gap.
          x - width - (style.spacing ?? 0)
        : style.align === 'center'
          ? x - width / 2
          : x;
    this.doc.fillColor(style.color).text(value, left, Math.round(baseline), {
      baseline: 'alphabetic',
      lineBreak: false,
      characterSpacing: style.spacing ?? 0,
    });
  }

  /** One line of text, set smaller if that is what it takes to stay within `maxWidth`. */
  private fitText(
    value: string,
    x: number,
    baseline: number,
    maxWidth: number,
    style: TextStyle,
  ) {
    const width = this.width(value, style);
    const size =
      width > maxWidth ? (style.size * maxWidth) / width : style.size;
    this.text(value, x, baseline, { ...style, size });
  }

  private rect(x: number, y: number, w: number, h: number, color: string) {
    this.doc.rect(x, y, w, h).fill(color);
  }

  private wrap(value: string, maxWidth: number, style: TextStyle): string[] {
    const fits = (text: string) => this.width(text, style) <= maxWidth;
    const lines: string[] = [];

    for (const paragraph of value.split(/\r?\n/)) {
      let line = '';
      for (let word of paragraph.split(/\s+/).filter(Boolean)) {
        if (line && fits(`${line} ${word}`)) {
          line = `${line} ${word}`;
          continue;
        }
        if (line) lines.push(line);
        // A single word wider than the column (a long URL, say) is cut to fit.
        while (!fits(word) && word.length > 1) {
          let end = word.length - 1;
          while (end > 1 && !fits(word.slice(0, end))) end--;
          lines.push(word.slice(0, end));
          word = word.slice(end);
        }
        line = word;
      }
      if (line) lines.push(line);
    }
    return lines;
  }

  private logo(paths: string[], x: number, y: number, scale: number) {
    this.doc.save().translate(x, y).scale(scale);
    for (const path of paths) this.doc.path(path).fill(COLOR.blue);
    this.doc.restore();
  }

  // ---- Page furniture ----

  private startPage() {
    this.doc.addPage();
    this.page++;
    this.doc.scale(PX_TO_PT);

    // Header. The offsets put the artwork's own bounding box on the margin.
    this.logo([...LOGO_MARK, ...LOGO_LETTERS], 83.2 - 15.2 * 0.28, 31.1, 0.28);
    this.fitText(this.model.runningHead, RIGHT, 55, 480, {
      size: 12,
      color: COLOR.grey,
      align: 'right',
    });
    this.rect(BOX_LEFT, 66, BOX_WIDTH, 1, COLOR.headRule);

    // Footer.
    this.rect(BOX_LEFT, 1004, BOX_WIDTH, 1, COLOR.blue);
    this.rect(BOX_LEFT, 1014, 22, 11, COLOR.black);
    this.logo(LOGO_MARK, 83.1 - 15.2 * 0.163, 1009.2, 0.163);
    const style: TextStyle = { size: 11.33, color: COLOR.footer };
    this.fitText(this.model.footer, 110.2, 1022, 500, style);
    this.text(`Confidential · Page ${this.page}`, RIGHT, 1022, {
      ...style,
      align: 'right',
    });
  }

  /** Moves to a new page when a block of `height` would run into the footer. */
  private ensureRoom(y: number, height: number): number {
    if (y + height <= CONTENT_BOTTOM) return y;
    this.startPage();
    return CONTINUED_TOP;
  }

  /** "01 Line Items" with its rule. `y` is where the previous block ended. */
  private sectionHeading(number: string, title: string, baseline: number) {
    const style: TextStyle = { size: 18.66, color: COLOR.blue, bold: true };
    this.text(number, LEFT, baseline, style);
    this.text(title, 106.5, baseline, { ...style, color: COLOR.black });
    this.rect(BOX_LEFT, baseline + 10, BOX_WIDTH, 1, COLOR.blue);
  }

  // ---- Blocks, top to bottom. Each returns the y where it ended. ----

  private drawHeading(): number {
    const { model } = this;
    this.text(model.draft ? 'DRAFT INVOICE' : 'INVOICE', LEFT, 115, {
      size: 36,
      color: COLOR.black,
      bold: true,
      spacing: 2.5,
    });

    const numberStyle: TextStyle = {
      size: 14.66,
      color: COLOR.blue,
      bold: true,
    };
    this.text(model.number, LEFT, 143, numberStyle);
    this.text(
      `· ${model.issueDate}`,
      LEFT + this.width(model.number, numberStyle) + 3.31,
      143,
      { size: 14.66, color: COLOR.grey },
    );

    const subjectStyle: TextStyle = { size: 13.33, color: COLOR.black };
    const subject = this.wrap(model.subject, 324, subjectStyle);
    subject.forEach((line, i) =>
      this.text(line, LEFT, 164 + i * 17, subjectStyle),
    );

    const height = 102 + Math.max(0, subject.length - 1) * 17;
    this.rect(418, 67, 316, height, COLOR.blue);
    const right = 722.4;
    this.text(model.amount.label, right, 91, {
      size: 10.66,
      color: COLOR.white,
      bold: true,
      spacing: 2.5,
      align: 'right',
    });
    this.fitText(model.amount.value, right, 130, 290, {
      size: 33.33,
      color: COLOR.white,
      bold: true,
      align: 'right',
    });
    this.text(model.amount.note, right, 156, {
      size: 12,
      color: COLOR.white,
      align: 'right',
    });
    return 67 + height;
  }

  private drawMeta(after: number): number {
    const top = after + 12;
    this.rect(BOX_LEFT, top, BOX_WIDTH, 48, COLOR.paleBlue);
    this.rect(BOX_LEFT, top, 4, 48, COLOR.blue);

    const columns = [95.6, 312.2, 528.8];
    this.model.meta.forEach(({ label, value }, i) => {
      if (i > 0) this.rect([301, 518][i - 1], top, 1, 48, COLOR.metaRule);
      this.text(label, columns[i], top + 18, {
        size: 10,
        color: COLOR.blue,
        bold: true,
        spacing: 1.5,
      });
      this.fitText(value, columns[i], top + 36, 195, {
        size: 14,
        color: COLOR.black,
        bold: true,
      });
    });
    return top + 48;
  }

  private drawParties(after: number): number {
    const top = after + 12;
    this.rect(BOX_LEFT, top, BOX_WIDTH, 29, COLOR.black);

    const parties: [string, string[], number][] = [
      ['From', this.model.from, 93.6],
      ['Bill To', this.model.billTo, 408],
    ];
    const depths = parties.map(([title, entries, x]) => {
      const heading: TextStyle = { size: 14, color: COLOR.white, bold: true };
      this.text(title, x, top + 19, heading);
      const lines = entries.flatMap((entry, i) => {
        const style: TextStyle =
          i === 0
            ? { ...heading, color: COLOR.black }
            : { size: 14, color: COLOR.grey };
        return this.wrap(entry, 300, style).map((line) => ({ line, style }));
      });
      lines.forEach(({ line, style }, i) =>
        this.text(line, x, top + 50 + i * 20, style),
      );
      return lines.length;
    });

    const bottom = top + 63 + (Math.max(...depths, 1) - 1) * 20;
    this.rect(BOX_LEFT, bottom, BOX_WIDTH, 1, COLOR.headRule);
    return bottom;
  }

  /**
   * Right edges of the number columns and the width left for the text. These
   * are the design's own widths; a column only grows, at the description's
   * expense, when an amount would otherwise crowd its neighbour.
   */
  private measureColumns() {
    const { items, columns } = this.model;
    const padding = 2 * 9.6;
    const widest = (values: string[], bold = false) =>
      Math.max(
        ...values.map((v) => this.width(v, { size: 14, color: '', bold })),
      );
    const amount = 724.4;
    const price =
      amount -
      Math.max(
        85,
        widest(
          items.map((i) => i.amount),
          true,
        ) + padding,
      );
    const quantity =
      price - Math.max(62, widest(items.map((i) => i.price)) + padding);
    const quantityWidth = widest([
      columns.quantity,
      ...items.map((i) => i.quantity),
    ]);
    return {
      amount,
      price,
      quantity,
      text: Math.min(405, quantity - quantityWidth - padding - 119.6),
    };
  }

  private drawItemsHead(top: number): number {
    this.rect(BOX_LEFT, top, BOX_WIDTH, 29, COLOR.black);
    const style: TextStyle = { size: 13.33, color: COLOR.white, bold: true };
    const { columns } = this.model;
    const right: TextStyle = { ...style, align: 'right' };
    this.text('#', 95.6, top + 19, { ...style, align: 'center' });
    this.text('Description', 119.6, top + 19, style);
    this.text(columns.quantity, this.columns.quantity, top + 19, right);
    this.text(columns.price, this.columns.price, top + 19, right);
    this.text('Amount', this.columns.amount, top + 19, right);
    return top + 29;
  }

  private drawItems(after: number): number {
    this.columns = this.measureColumns();
    this.sectionHeading('01', 'Line Items', after + 31);
    let y = this.drawItemsHead(after + 50);

    const body: TextStyle = { size: 14, color: COLOR.black };
    const titleStyle: TextStyle = { ...body, bold: true };
    const detailStyle: TextStyle = { size: 12.66, color: COLOR.grey };
    const titlePitch = 19;
    const detailPitch = 17.5;
    const rowHeight = (titleLines: number, detailLines: number) =>
      13.8 +
      (titleLines ? 20.2 + (titleLines - 1) * titlePitch : 0) +
      detailLines * detailPitch;

    this.model.items.forEach((item, i) => {
      let title = this.wrap(item.title, this.columns.text, titleStyle);
      let detail = this.wrap(item.detail, this.columns.text, detailStyle);

      // A row that doesn't fit moves to the next page whole. One that would
      // not fit on any page is split where it stands instead, as is the first
      // row: moving that would leave page 1 with an empty table.
      const height = rowHeight(title.length, detail.length);
      const fitsOnOnePage = CONTINUED_TOP + 29 + height <= CONTENT_BOTTOM;
      const room = CONTENT_BOTTOM - y;
      if (i > 0 && height > room && (fitsOnOnePage || room < 120)) {
        this.startPage();
        y = this.drawItemsHead(CONTINUED_TOP);
      }

      for (;;) {
        const piece = detail.splice(
          0,
          Math.max(
            1,
            Math.floor(
              (CONTENT_BOTTOM - y - rowHeight(title.length, 0)) / detailPitch,
            ),
          ),
        );
        const bottom = y + rowHeight(title.length, piece.length);
        const ruleTop = Math.round(y - 0.5);
        const ruleBottom = Math.round(bottom - 0.5);
        if (i % 2 === 1) {
          this.rect(
            BOX_LEFT,
            ruleTop,
            BOX_WIDTH,
            ruleBottom - ruleTop,
            COLOR.paleBlue,
          );
          this.rect(BOX_LEFT, ruleTop, BOX_WIDTH, 1, COLOR.rowRule);
        }
        this.rect(BOX_LEFT, ruleBottom, BOX_WIDTH, 1, COLOR.rowRule);

        if (title.length > 0) {
          this.text(String(i + 1), 95.6, y + 20, {
            ...body,
            color: COLOR.grey,
            align: 'center',
          });
          title.forEach((line, n) =>
            this.text(line, 119.6, y + 20 + n * titlePitch, titleStyle),
          );
          const right: TextStyle = { ...body, align: 'right' };
          this.text(item.quantity, this.columns.quantity, y + 20, right);
          this.text(item.price, this.columns.price, y + 20, right);
          this.text(item.amount, this.columns.amount, y + 20, {
            ...right,
            bold: true,
          });
        }
        const detailTop = y + rowHeight(title.length, 0) + 6.2;
        piece.forEach((line, n) =>
          this.text(line, 119.6, detailTop + n * detailPitch, detailStyle),
        );
        y = bottom;

        if (detail.length === 0) break;
        title = [];
        this.startPage();
        y = this.drawItemsHead(CONTINUED_TOP);
      }
    });
    return Math.round(y);
  }

  private drawTotals(after: number): number {
    const { totals, grandTotal } = this.model;
    let y = this.ensureRoom(after, totals.length * 28 + 29);
    const left = 451;
    const width = BOX_RIGHT - left;

    for (const row of totals) {
      this.text(row.label, 461.2, y + 18, { size: 14, color: COLOR.black });
      this.text(row.value, 724.4, y + 18, {
        size: 14,
        color: row.accent ? COLOR.blue : COLOR.black,
        bold: true,
        align: 'right',
      });
      this.rect(left, y + 27, width, 1, COLOR.rowRule);
      y += 28;
    }

    this.rect(left, y, width, 29, COLOR.blue);
    const style: TextStyle = { size: 16, color: COLOR.white, bold: true };
    this.text(grandTotal.label, 461.2, y + 20, style);
    this.fitText(grandTotal.value, 724.4, y + 20, 130, {
      ...style,
      align: 'right',
    });
    return y + 29;
  }

  private drawPayment(after: number): number {
    const { payment } = this.model;
    if (!payment) return after;

    const noteStyle: TextStyle = {
      size: 11.33,
      color: COLOR.payNote,
      align: 'center',
    };
    const hintStyle: TextStyle = { size: 11.73, color: COLOR.grey };
    const notes = payment.notes.flatMap((n) => this.wrap(n, 142, noteStyle));
    const hint = this.wrap(payment.hint, 455, hintStyle);
    const rows = Math.max(payment.left.length, payment.right.length);
    const height = Math.max(
      47 + rows * 20 + hint.length * 14,
      notes.length * 15.3 + 48,
    );

    const buttonsHeight = payment.buttons.length > 0 ? 29 : 0;
    const start = this.ensureRoom(after, 51 + height + buttonsHeight);
    this.sectionHeading('02', 'How to Pay', start + 30);
    const top = start + 51;
    this.rect(BOX_LEFT, top, BOX_WIDTH, height, COLOR.paleBlue);
    this.rect(BOX_LEFT, top, 4, height, COLOR.blue);

    const x = 97.6;
    this.fitText(payment.heading, x, top + 23, 455, {
      size: 14,
      color: COLOR.black,
      bold: true,
    });
    this.drawAccountRows(payment.left, payment.right, x, top + 45);
    hint.forEach((line, i) =>
      this.text(line, x, top + 47 + rows * 20 + i * 14, hintStyle),
    );

    const boxLeft = 566;
    this.rect(boxLeft, top, BOX_RIGHT - boxLeft, height, COLOR.black);
    const centre = 650.4;
    const first = top + height / 2 - 27.5 + ((4 - notes.length) * 15.3) / 2;
    this.fitText(payment.callToAction, centre, first, 148, {
      size: 17.33,
      color: COLOR.white,
      bold: true,
      align: 'center',
    });
    notes.forEach((line, i) =>
      this.text(line, centre, first + 22 + i * 15.3, noteStyle),
    );

    this.drawPayButtons(payment.buttons, top + height);
    return top + height + buttonsHeight;
  }

  /** Equal, clickable buttons along the bottom of the panel. Edges sit on whole pixels so every gap shows. */
  private drawPayButtons(
    buttons: { label: string; url: string }[],
    top: number,
  ) {
    const gap = 2;
    const edge = (i: number) =>
      BOX_LEFT + Math.round((i * (BOX_WIDTH + gap)) / buttons.length);
    buttons.forEach(({ label, url }, i) => {
      const left = edge(i);
      const width = edge(i + 1) - gap - left;
      this.rect(left, top + gap, width, 29 - gap, COLOR.blue);
      this.fitText(label, left + width / 2, top + 20, width - 16, {
        size: 13.33,
        color: COLOR.white,
        bold: true,
        align: 'center',
      });
      this.doc.link(left, top + gap, width, 29 - gap, url);
    });
  }

  /** Two label/value pairs per row. Columns are as wide as their longest entry, as in the design. */
  private drawAccountRows(
    left: LabelledValue[],
    right: LabelledValue[],
    x: number,
    baseline: number,
  ) {
    const available = 556 - x;
    const gap = { label: 8, pair: 12 };

    const layout = (size: number) => {
      const label: TextStyle = { size, color: COLOR.grey };
      const value: TextStyle = { size, color: COLOR.black, bold: true };
      const widest = (texts: string[], style: TextStyle) =>
        Math.max(0, ...texts.map((t) => this.width(t, style)));
      const x2 =
        x +
        widest(
          left.map((r) => r.label),
          label,
        ) +
        gap.label;
      const x3 =
        x2 +
        widest(
          left.map((r) => r.value),
          value,
        ) +
        gap.pair;
      const x4 =
        x3 +
        widest(
          right.map((r) => r.label),
          label,
        ) +
        gap.label;
      const end =
        x4 +
        widest(
          right.map((r) => r.value),
          value,
        );
      return { label, value, x2, x3, x4, width: end - x };
    };

    let grid = layout(13.33);
    // A long account holder name shrinks the rows rather than running into the black box.
    if (grid.width > available) grid = layout((13.33 * available) / grid.width);

    left.forEach((row, i) => {
      this.text(row.label, x, baseline + i * 20, grid.label);
      this.text(row.value, grid.x2, baseline + i * 20, grid.value);
    });
    right.forEach((row, i) => {
      this.text(row.label, grid.x3, baseline + i * 20, grid.label);
      this.text(row.value, grid.x4, baseline + i * 20, grid.value);
    });
  }

  private drawTerms(after: number) {
    const { model } = this;
    const body: TextStyle = { size: 12.4, color: COLOR.terms };
    const label: TextStyle = {
      size: 10,
      color: COLOR.blue,
      bold: true,
      spacing: 1.5,
    };
    const pitch = 17.6;

    let y = after;
    if (model.terms.length > 0) {
      const terms = model.terms.map((term) =>
        this.wrap(term, RIGHT - 91.6, body),
      );
      const count = terms.flat().length;
      y = this.ensureRoom(y, 41 + (count - 1) * pitch + 8);
      this.text('TERMS', LEFT, y + 22, label);
      let baseline = y + 41;
      for (const lines of terms) {
        lines.forEach((line, i) => {
          if (i === 0) {
            this.rect(BOX_LEFT, Math.round(baseline) - 8, 5, 5, COLOR.blue);
          }
          this.text(line, 91.6, baseline, body);
          baseline += pitch;
        });
      }
      y = baseline - pitch;
    }

    if (model.notes) {
      let lines = this.wrap(model.notes, RIGHT - LEFT, body);
      y = this.ensureRoom(y, 41 + Math.min(lines.length, 3) * pitch);
      this.text('NOTES', LEFT, y + 22, label);
      let baseline = y + 41;
      while (lines.length > 0) {
        if (baseline > CONTENT_BOTTOM) {
          this.startPage();
          baseline = CONTINUED_TOP + 14;
        }
        this.text(lines[0], LEFT, baseline, body);
        lines = lines.slice(1);
        baseline += pitch;
      }
      y = baseline - pitch;
    }

    if (model.closingLine) {
      y = this.ensureRoom(y, 33);
      this.fitText(model.closingLine, LEFT, y + 27, RIGHT - LEFT, {
        size: 15.33,
        color: COLOR.blue,
        bold: true,
      });
    }
  }
}

/**
 * Returns a finished, readable PDF stream. Everything is drawn before this
 * returns, so a drawing error surfaces as an exception the caller can turn
 * into a proper response, not as a half-sent file.
 */
export function renderInvoicePdf(
  model: InvoicePdfModel,
): NodeJS.ReadableStream {
  return new InvoicePdfRenderer(model).render();
}
