import {
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFOptionList,
  PDFRadioGroup,
  PDFTextField,
  StandardFonts,
  type PDFFont,
} from "pdf-lib";
import type { FormFieldMapping } from "@shared/schema";
import { valueFor } from "./sources";

// DOC-1: fill a school's PDF form. AcroForm fields are set by name; flat
// PDFs get text drawn at x/y. Each filled form is flattened, so several can
// be merged into one printable PDF without their field names clashing.

export const MAX_TEMPLATE_BYTES = 10 * 1024 * 1024;
const DEFAULT_SIZE = 10;
const MIN_SIZE = 6;

export interface TemplateInspection {
  pages: Array<{ width: number; height: number }>;
  fields: Array<{ name: string; type: "text" | "checkbox" | "dropdown" | "radio" | "other"; page: number | null; width: number | null }>;
}

export async function inspectTemplate(bytes: Uint8Array): Promise<TemplateInspection> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const pageRefs = pages.map((p) => p.ref);
  const fields = doc.getForm().getFields().map((f) => {
    const widget = f.acroField.getWidgets()[0];
    const pRef = widget?.P();
    const page = pRef ? pageRefs.findIndex((r) => r === pRef) : -1;
    const type = f instanceof PDFTextField ? "text" : f instanceof PDFCheckBox ? "checkbox"
      : f instanceof PDFDropdown || f instanceof PDFOptionList ? "dropdown" : f instanceof PDFRadioGroup ? "radio" : "other";
    return { name: f.getName(), type, page: page >= 0 ? page : null, width: widget ? widget.getRectangle().width : null } as TemplateInspection["fields"][number];
  });
  return { pages: pages.map((p) => ({ width: p.getWidth(), height: p.getHeight() })), fields };
}

/** The largest size ≤ `size` at which `text` fits `width`, never below MIN_SIZE. */
export function fitSize(font: PDFFont, text: string, size: number, width: number | null | undefined): number {
  if (!width || width <= 0) return size;
  let s = size;
  while (s > MIN_SIZE && font.widthOfTextAtSize(text, s) > width) s -= 0.5;
  return s;
}

const truthy = (v: string) => !!v && !["false", "0", "no", "n"].includes(v.trim().toLowerCase());

export interface FillProblem { field: string; message: string }

/** Fills one template into a new, flattened document. */
export async function fillTemplate(
  bytes: Uint8Array,
  mappings: FormFieldMapping[],
  values: Record<string, string>,
  opts: { flatten?: boolean } = {},
): Promise<{ doc: PDFDocument; problems: FillProblem[] }> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = doc.getForm();
  const problems: FillProblem[] = [];

  for (const m of mappings) {
    const text = valueFor(values, m.source).replace(/[^\x20-\x7E -ÿ]/g, "");
    if (m.pdfField) {
      const field = form.getFieldMaybe(m.pdfField);
      if (!field) { problems.push({ field: m.pdfField, message: "No such field in the PDF" }); continue; }
      try {
        if (field instanceof PDFTextField) {
          const max = field.getMaxLength();
          const t = max ? text.slice(0, max) : text;
          const width = field.acroField.getWidgets()[0]?.getRectangle().width;
          field.setFontSize(fitSize(font, t, m.size ?? DEFAULT_SIZE, width ? width - 4 : null));
          field.setText(t);
        } else if (field instanceof PDFCheckBox) {
          if (truthy(text)) field.check(); else field.uncheck();
        } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
          if (text && field.getOptions().includes(text)) field.select(text);
        } else if (field instanceof PDFRadioGroup) {
          if (text && field.getOptions().includes(text)) field.select(text);
        }
      } catch (err: any) {
        problems.push({ field: m.pdfField, message: err?.message ?? "Could not fill" });
      }
      continue;
    }
    if (!text) continue;
    const pageIndex = m.page ?? 0;
    if (pageIndex < 0 || pageIndex >= doc.getPageCount() || m.x == null || m.y == null) {
      problems.push({ field: `page ${pageIndex + 1} @ ${m.x},${m.y}`, message: "Position is off the form" });
      continue;
    }
    const page = doc.getPage(pageIndex);
    const size = fitSize(font, text, m.size ?? DEFAULT_SIZE, m.maxWidth ?? page.getWidth() - m.x - 18);
    page.drawText(text, { x: m.x, y: m.y, size, font });
  }

  form.updateFieldAppearances(font);
  if (opts.flatten !== false) form.flatten();
  return { doc, problems };
}

/** Several filled forms as one PDF, in order. */
export async function mergeDocuments(docs: PDFDocument[]): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  for (const d of docs) {
    const pages = await out.copyPages(d, d.getPageIndices());
    for (const p of pages) out.addPage(p);
  }
  return out.save();
}
