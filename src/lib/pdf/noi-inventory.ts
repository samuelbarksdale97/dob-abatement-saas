// No model calls: compare the extraction with the PDF's physical pages and printed rows.
export async function inspectNOI(bytes: Buffer) {
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, verbosity: 0 });
  try {
    const doc = await task.promise;
    const rows: { item: number; days: number | null; code: string }[] = [];
    const exhibits: number[] = [];
    const emptyPages: number[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const tokens = (await page.getTextContent()).items.flatMap(t =>
        'str' in t && t.str.trim() ? [{ text: t.str.trim(), x: t.transform[4], y: t.transform[5] }] : []);
      if (tokens.some(t => /^Exhibit\s+\d+$/i.test(t.text))) exhibits.push(n);
      // D.C. item numbers, citations and abatement periods share a baseline.
      // The header may be on the previous page. Never use a general response period.
      for (const code of tokens.filter(t => /^(?:12-G DCMR|IPMC)\s*§*\s*\d+(\.\d+)*(?: and [\d.]+ \(\d+\))?$/i.test(t.text))) {
        const line = tokens.filter(t => Math.abs(t.y - code.y) < 2);
        const number = line.find(t => t.x < code.x && t.x < 65 && /^\d+$/.test(t.text));
        if (!number) continue;
        const period = line.find(t => t.x > code.x && /^\d+ (?:calendar )?days?$/i.test(t.text));
        rows.push({ item: Number(number.text), days: period ? parseInt(period.text, 10) : null, code: code.text });
      }
      // Some exports end with a packet footer and no photo. Scanned pages
      // with no selectable text are not empty just because OCR is unavailable.
      if (tokens.length <= 2 && tokens.every(t => /^(?:Exhibit 1 NOI Evidence Packet|\d+)$/.test(t.text))) {
        const ops = (await page.getOperatorList()).fnArray;
        if (!ops.includes(OPS.paintImageXObject) && !ops.includes(OPS.paintInlineImageXObject) &&
            !ops.includes(OPS.paintImageMaskXObject) && !ops.includes(OPS.paintImageXObjectRepeat) &&
            tokens.some(t => t.text === 'Exhibit 1 NOI Evidence Packet')) emptyPages.push(n);
      }
      page.cleanup();
    }
    return { pageCount: doc.numPages, rows, exhibits, emptyPages };
  } finally {
    await task.destroy();
  }
}

export type Inventory = Awaited<ReturnType<typeof inspectNOI>>;
