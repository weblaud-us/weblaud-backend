import { Letterhead } from './letterhead';
import type { Salary, Kind } from '../work/calendar';

type Payslip = {
  month: string;
  paidOn: string;
  userName: string;
  employmentType: Kind;
  salary: Salary & { gross: number };
  approvedMinutes: number | null;
  expectedMinutes: number;
  hourlyRate: number | null;
  computedAmount: number;
  adjustment: number;
  adjustmentReason: string | null;
  amount: number;
};

const hours = (minutes: number) =>
  Math.floor(minutes / 60) +
  'h' +
  (minutes % 60 ? ' ' + (minutes % 60) + 'm' : '');
const money = (value: number) => 'BDT ' + value.toLocaleString('en-US');
const toDate = (date: string, day = true) =>
  new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    day: day ? 'numeric' : undefined,
    month: 'long',
    year: 'numeric',
  });

// Display the payment snapshot exactly as recorded, including adjustments.
export function payslipPdf(p: Payslip) {
  const doc = new Letterhead('Payslip', 'Employee payroll');
  doc.heading(toDate(p.month + '-01', false), {
    label: 'TOTAL PAID',
    value: money(p.amount),
  });
  doc.section('Employee');
  doc.row('Name', p.userName, { bold: true });
  doc.row(
    'Work arrangement',
    p.employmentType === 'remote' ? 'Remote' : 'Onsite',
  );
  doc.row('Paid on', toDate(p.paidOn));
  doc.section('Monthly package');
  doc.row('Basic salary', money(p.salary.basic), { money: true });
  doc.row('House rent', money(p.salary.houseRent), { money: true });
  doc.row('Other benefits', money(p.salary.otherBenefits), { money: true });
  doc.row('Monthly gross', money(p.salary.gross), { money: true, bold: true });
  doc.section('Payment breakdown');
  if (p.approvedMinutes !== null) {
    doc.row(
      'Approved / expected',
      hours(p.approvedMinutes) + ' / ' + hours(p.expectedMinutes),
      { money: true },
    );
    if (p.hourlyRate !== null)
      doc.row('Hourly rate', 'BDT ' + p.hourlyRate.toFixed(2), { money: true });
  }
  doc.row('Calculated pay', money(p.computedAmount), { money: true });
  doc.row('Adjustment', money(p.adjustment), { money: true });
  if (p.adjustmentReason) doc.row('Adjustment reason', p.adjustmentReason);
  doc.row('Total paid', money(p.amount), { money: true, bold: true });
  return doc.finish();
}
