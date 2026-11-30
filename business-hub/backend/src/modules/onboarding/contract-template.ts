import { BadRequestException } from '@nestjs/common';
import Docxtemplater from 'docxtemplater';
import PizZip from 'pizzip';
import { checkSafety } from './template-safety';

export const MARKERS = [
  'employee_name', 'employee_name_ar', 'nationality', 'job_title', 'job_title_ar', 'branch', 'employer_name', 'tax_number',
  'start_date', 'end_date', 'contract_type', 'basic_salary', 'allowances', 'total_salary', 'probation_months', 'weekly_hours', 'offer_number', 'today',
  'national_id', 'date_of_birth', 'address', 'iban',
] as const;
// Only the candidate can supply these, so a contract using them is completed before signing.
export const PERSONAL = ['national_id', 'date_of_birth', 'address', 'iban'] as const;
export type MarkerValues = Partial<Record<(typeof MARKERS)[number], string>>;

// Compiles the document (body, headers, footers), noting every marker it holds.
function open(file: Buffer) {
  const found = new Set<string>();
  try {
    const zip = new PizZip(file);
    if (!zip.file('word/document.xml')) throw new Error('no Word document inside');
    const doc = new Docxtemplater(zip, {
      delimiters: { start: '{{', end: '}}' },
      paragraphLoop: true,
      linebreaks: true,
      nullGetter: () => '',
      parser: (tag: string) => {
        found.add(tag.trim());
        return { get: (scope: Record<string, string>) => scope[tag.trim()] };
      },
    });
    return { zip, doc, found };
  } catch (e: any) {
    const why = e?.properties?.errors?.map((x: any) => x.properties?.explanation).filter(Boolean).join('; ') || e.message;
    throw new BadRequestException(`This is not a readable Word (.docx) template: ${why}`);
  }
}

// Refuses a template that is unreadable, uses unknown markers, or would make the server fetch something when converting.
export function checkTemplate(file: Buffer): Set<string> {
  const { zip, found } = open(file);
  checkSafety(zip);
  const unknown = [...found].filter((m) => !(MARKERS as readonly string[]).includes(m));
  if (unknown.length) throw new BadRequestException(`Unknown marker(s): ${unknown.join(', ')}`);
  return found;
}

// A document without markers would go to the candidate exactly as written, blanks and all.
export function requireMarkers(file: Buffer): Set<string> {
  const found = checkTemplate(file);
  if (!found.size) throw new BadRequestException('This document has no markers such as {{employee_name}}, so nothing would be filled in. Type the markers where the blanks are, then upload it again.');
  return found;
}

export function fillTemplate(file: Buffer, values: MarkerValues): Buffer {
  checkTemplate(file); // also covers templates uploaded under earlier rules
  const { doc } = open(file);
  doc.render(values);
  return doc.getZip().generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}
