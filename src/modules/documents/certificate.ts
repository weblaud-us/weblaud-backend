import type {
  ContractDocument,
  ContractAcceptance,
} from '../contract/schemas/contract.schema';
import {
  DOCUMENT_TYPE_LABEL,
  SignatureChannel,
} from '../contract/schemas/contract.schema';
import { Letterhead } from './letterhead';

export function certificatePdf(
  contract: ContractDocument,
  kind: 'acceptance' | 'signature',
  organization?: string,
) {
  const accepted = contract.acceptance;
  if (!accepted) throw new Error('A certificate requires a signature.');
  const detailed = kind === 'signature';
  const doc = new Letterhead(
    detailed ? 'Signature certificate' : 'Certificate of acceptance',
    'Electronic signatures',
  );
  const type = DOCUMENT_TYPE_LABEL[contract.type] ?? 'document';
  doc.heading(
    type.charAt(0).toUpperCase() +
      type.slice(1) +
      '   /   Version ' +
      contract.version,
  );
  doc.section('Document');
  doc.row('Title', contract.title, { bold: true });
  if (organization) doc.row('Organization', organization);
  doc.row('Reference', String(contract._id));
  const digest = contract.documentSha256 ?? accepted.documentSha256;
  if (digest) doc.row('SHA-256 of original', digest, { small: true });

  const second = detailed ? contract.countersignature : undefined;
  const twoParties = detailed && (contract.requiresCountersign || !!second);
  doc.section(detailed ? 'Signatures' : 'Acceptance record', 120);
  if (twoParties)
    doc.row('Signed for', ['Client', 'WebLaud LLC'], { bold: true });
  const field = (
    label: string,
    get: (signer: ContractAcceptance) => string | undefined,
    small = false,
  ) => {
    const first = get(accepted);
    const other = second && get(second);
    if (!first && !other) return;
    const pending = !second && label === 'Name' ? 'Awaiting signature' : '—';
    doc.row(
      label,
      twoParties ? [first || '—', other || pending] : first || '—',
      { small, bold: label === 'Name' },
    );
  };
  field('Name', (r) => r.name);
  field('Title', (r) => r.signerTitle);
  if (detailed) field('Email', (r) => r.email);
  field('Signed at', (r) => r.acceptedAt.toUTCString());
  field('IP address', (r) => r.ip);
  field('Signed via', (r) =>
    r.via === SignatureChannel.LINK ? 'Secure email link' : 'Client portal',
  );
  field('Device', (r) => r.userAgent, true);
  if (twoParties)
    doc.signatures(accepted.signatureImage, second?.signatureImage);
  else doc.signatures(accepted.signatureImage);
  if (detailed) {
    const events: [string, Date | undefined][] = [
      [
        'Created',
        (contract as ContractDocument & { createdAt?: Date }).createdAt,
      ],
      ['Sent', contract.sentAt],
      ['First opened', contract.firstViewedAt],
      ['Signed by client', accepted.acceptedAt],
      ['Countersigned', contract.countersignature?.acceptedAt],
    ];
    doc.section(
      'Audit trail',
      44 +
        22 *
          (events.filter(([, at]) => at).length + Number(!!contract.viewCount)),
    );
    for (const [label, at] of events)
      if (at) doc.row(label, at.toUTCString(), { small: true });
    if (contract.viewCount)
      doc.row('Opens before signing', String(contract.viewCount));
  }
  doc.note(
    'WebLaud generated this certificate from the stored signature records.' +
      (digest
        ? ' The SHA-256 fingerprint identifies the original file that was signed.'
        : ''),
  );
  return doc.finish();
}
