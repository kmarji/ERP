import { unzipSync, strFromU8 } from 'fflate';

// Plain text out of an uploaded file. Returns '' for types we cannot read (video, images, legacy .doc/.ppt).
// ponytail: regex XML strip, not a real OOXML parser; fine for question generation, not for faithful layout.
const xmlText = (xml: string) => xml.replace(/<\/(w:p|a:p|row)>/g, '\n').replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

export async function extractText(filename: string, mimeType: string, data: Buffer): Promise<string> {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  try {
    if (/^text\//.test(mimeType) || ['txt', 'md', 'csv'].includes(ext)) return data.toString('utf8');
    if (ext === 'pdf' || mimeType === 'application/pdf') {
      const pdf = require('pdf-parse/lib/pdf-parse.js'); // the package root runs a debug read on import
      return (await pdf(data, { max: 100 })).text as string;
    }
    if (['docx', 'pptx', 'xlsx'].includes(ext)) {
      let budget = 20_000_000; // total uncompressed bytes we agree to inflate (zip-bomb guard; sizes are read from the zip header before inflating)
      const want = { docx: /^word\/document\.xml$/, pptx: /^ppt\/slides\/slide\d+\.xml$/, xlsx: /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/ }[ext as 'docx'];
      const files = unzipSync(new Uint8Array(data), { filter: (f) => want.test(f.name) && (budget -= f.originalSize) >= 0 });
      return Object.keys(files).sort().map((k) => xmlText(strFromU8(files[k]))).join('\n').replace(/[ \t]+/g, ' ');
    }
  } catch { /* unreadable or corrupt file: treated as no text */ }
  return '';
}
