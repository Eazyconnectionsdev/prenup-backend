import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  TextRun,
} from 'docx';
import JSZip from 'jszip';


export interface AgreementDocumentData {
  caseId: string;
  myInformation?: Record<string, any>;
  partnerInformation?: Record<string, any>;
  jointInformation?: Record<string, any>;
}

export const THEME = {
  headingFont: 'Cambria',
  bodyFont: 'Calibri',
  navy: '1F3864',
  slate: '2E5395',
  text: '2D2D2D',
  titleSize: 44,
  heading1Size: 32,
  heading2Size: 26,
  bodySize: 22,
};


export async function buildAgreementDocxBuffer(
  data: AgreementDocumentData,
): Promise<Buffer> {
  const sections: Paragraph[] = [];

  sections.push(
    new Paragraph({
      heading: HeadingLevel.TITLE,
      children: [
        new TextRun('Prenuptial Agreement — Financial Disclosure Summary'),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [
        new TextRun({ text: `Case ID: ${data.caseId}`, color: '666666', size: 18 }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [
        new TextRun({
          text: `Generated: ${new Date().toLocaleString('en-GB')}`,
          color: '666666',
          size: 18,
        }),
      ],
      spacing: { after: 300 },
    }),
  );

  sections.push(
    new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('Party 1 (Owner) Information')] }),
  );
  addFieldGroupsToDoc(sections, [
    ['Personal Information', data.myInformation?.personalInformation],
    ['Legal Declaration', data.myInformation?.legalDeclaration],
    ['Family & Dependents', data.myInformation?.familyAndDependents],
    ['Individual Assets', data.myInformation?.individualAssets],
    ['Income & Revenue', data.myInformation?.incomeAndRevenue],
    ['Liabilities & Debts', data.myInformation?.liabilitiesAndDebts],
  ]);

  sections.push(
    new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('Party 2 (Partner) Information')] }),
  );
  addFieldGroupsToDoc(sections, [
    ['Personal Information', data.partnerInformation?.personalInformation],
    ['Legal Declaration', data.partnerInformation?.legalDeclaration],
    ['Family & Dependents', data.partnerInformation?.familyAndDependents],
    ['Individual Assets', data.partnerInformation?.individualAssets],
    ['Income & Revenue', data.partnerInformation?.incomeAndRevenue],
    ['Liabilities & Debts', data.partnerInformation?.liabilitiesAndDebts],
  ]);

  sections.push(
    new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('Joint Information')] }),
  );
  addFieldGroupsToDoc(sections, [
    ['Joint Assets', data.jointInformation?.jointAssets],
    ['Joint Income & Revenue', data.jointInformation?.jointIncomeAndRevenue],
    ['Joint Liabilities & Debts', data.jointInformation?.jointLiabilitiesAndDebts],
    [
      'Matrimonial Agreement & Intentions',
      data.jointInformation?.matrimonialAgreement,
    ],
  ]);

  const doc = new Document({
    styles: {
      default: {
        document: {
          run: { font: THEME.bodyFont, size: THEME.bodySize, color: THEME.text },
          paragraph: { spacing: { line: 276 } }, // ~1.15 line spacing
        },
      },
      paragraphStyles: [
        {
          id: 'Title',
          name: 'Title',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: { font: THEME.headingFont, size: THEME.titleSize, bold: true, color: THEME.navy },
          paragraph: { alignment: AlignmentType.CENTER, spacing: { after: 120 } },
        },
        {
          id: 'Heading1',
          name: 'Heading 1',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: { font: THEME.headingFont, size: THEME.heading1Size, bold: true, color: THEME.navy },
          paragraph: {
            spacing: { before: 360, after: 200 },
            border: {
              bottom: { color: THEME.navy, space: 4, style: BorderStyle.SINGLE, size: 8 },
            },
          },
        },
        {
          id: 'Heading2',
          name: 'Heading 2',
          basedOn: 'Normal',
          next: 'Normal',
          quickFormat: true,
          run: { font: THEME.headingFont, size: THEME.heading2Size, bold: true, color: THEME.slate },
          paragraph: { spacing: { before: 240, after: 120 } },
        },
      ],
    },
    sections: [{ children: sections }],
  });

  const rawBuffer = await Packer.toBuffer(doc);
  return enableTrackChangesByDefault(rawBuffer);
}


function addFieldGroupsToDoc(
  sections: Paragraph[],
  groups: [string, Record<string, any> | undefined][],
): void {
  for (const [groupLabel, group] of groups) {
    sections.push(
      new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(groupLabel)] }),
    );

    // Typed sub-schemas arrive as mongoose subdocuments, whose own enumerable
    // properties are internals rather than the answers
    const data =
      typeof (group as any)?.toObject === 'function'
        ? (group as any).toObject()
        : group;

    if (!data || Object.keys(data).length === 0) {
      sections.push(
        new Paragraph({
          children: [new TextRun({ text: 'No data provided.', italics: true, color: '888888' })],
          spacing: { after: 160 },
        }),
      );
      continue;
    }

    for (const [key, value] of Object.entries(data)) {
      if (HIDDEN_KEYS.has(key)) continue;
      addField(sections, formatFieldLabel(key), value, 0);
    }

    sections.push(new Paragraph({ text: '', spacing: { after: 120 } }));
  }
}

// Row ids and mongo internals identify a row to the app; they are not answers.
const HIDDEN_KEYS = new Set(['id', '_id', '__v']);

const INDENT_STEP = 360; // twips (1/4 inch)

/**
 * One answer. Nested answers (a treatment block, the special circumstances)
 * and lists of rows (properties, children, debts, inheritances...) are written
 * out field by field, indented under their heading, so every answer the forms
 * collect is readable in the document rather than dumped as JSON.
 */
function addField(sections: Paragraph[], label: string, value: unknown, level: number): void {
  const plain = toPlain(value);

  if (Array.isArray(plain) && plain.some(isPlainObject)) {
    pushHeadingLine(sections, label, level);
    plain.forEach((item, index) => {
      if (isPlainObject(item)) {
        pushHeadingLine(sections, `${singular(label)} ${index + 1}`, level + 1);
        addObjectFields(sections, item, level + 2);
      } else {
        pushValueLine(sections, `${singular(label)} ${index + 1}`, item, level + 1);
      }
    });
    return;
  }

  if (isPlainObject(plain)) {
    const entries = Object.entries(plain).filter(([k]) => !HIDDEN_KEYS.has(k));
    if (!entries.length) {
      pushValueLine(sections, label, null, level);
      return;
    }
    pushHeadingLine(sections, label, level);
    addObjectFields(sections, plain, level + 1);
    return;
  }

  pushValueLine(sections, label, plain, level);
}

function addObjectFields(sections: Paragraph[], obj: Record<string, unknown>, level: number): void {
  for (const [key, value] of Object.entries(obj)) {
    if (HIDDEN_KEYS.has(key)) continue;
    addField(sections, formatFieldLabel(key), value, level);
  }
}

function pushHeadingLine(sections: Paragraph[], label: string, level: number): void {
  sections.push(
    new Paragraph({
      indent: { left: INDENT_STEP * level },
      children: [new TextRun({ text: `${label}:`, bold: true, color: THEME.navy })],
      spacing: { after: 60 },
    }),
  );
}

function pushValueLine(sections: Paragraph[], label: string, value: unknown, level: number): void {
  sections.push(
    new Paragraph({
      indent: { left: INDENT_STEP * level },
      children: [
        new TextRun({ text: `${label}: `, bold: true, color: THEME.navy }),
        new TextRun({ text: formatFieldValue(value) }),
      ],
      spacing: { after: 80 },
    }),
  );
}

/** Subdocuments and ObjectIds become plain values before they are written. */
function toPlain(value: unknown): unknown {
  if (value && typeof (value as any).toObject === 'function') {
    return (value as any).toObject();
  }
  if (value && typeof (value as any).toHexString === 'function') {
    return (value as any).toHexString();
  }
  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

/** A row heading from its list label: "Children" -> "Child", "Businesses" -> "Business". */
function singular(label: string): string {
  if (/children$/i.test(label)) return label.replace(/ren$/i, '');
  if (/savings$/i.test(label)) return label;
  if (/sses$/i.test(label)) return label.replace(/es$/i, '');
  if (/(ies)$/i.test(label)) return label.replace(/ies$/i, 'y');
  if (/rows$/i.test(label)) return label.replace(/s$/i, '');
  if (/[^s]s$/i.test(label)) return label.replace(/s$/i, '');
  return label;
}

function formatFieldLabel(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());
}

function formatFieldValue(value: unknown): string {
  const plain = toPlain(value);
  if (plain === null || plain === undefined || plain === '') return 'N/A';
  if (typeof plain === 'boolean') return plain ? 'Yes' : 'No';
  if (Array.isArray(plain)) {
    if (!plain.length) return 'N/A';
    return plain.map((item) => formatFieldValue(item)).join(', ');
  }
  if (plain instanceof Date) return plain.toLocaleDateString('en-GB');
  if (typeof plain === 'object') return JSON.stringify(plain);
  return String(plain);
}

async function enableTrackChangesByDefault(docxBuffer: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docxBuffer);
  const settingsPath = 'word/settings.xml';
  const settingsFile = zip.file(settingsPath);

  if (!settingsFile) {
    throw new Error(
      `Expected ${settingsPath} in the generated docx but it was missing — ` +
        'cannot enable track-changes-by-default. (This part is normally ' +
        'always emitted by the docx package; if you hit this, something ' +
        'upstream changed.)',
    );
  }

  let xml = await settingsFile.async('string');

  if (!xml.includes('<w:trackRevisions')) {
    xml = xml.replace(/(<w:settings[^>]*>)/, `$1<w:trackRevisions/>`);
  }

  zip.file(settingsPath, xml);

  return zip.generateAsync({ type: 'nodebuffer' });
}