import 'reflect-metadata';
import { existsSync } from 'node:fs';
import mongoose from 'mongoose';
import {
  ClientProject,
  ClientProjectSchema,
} from '../src/modules/client-project/schemas/client-project.schema';
import {
  Invoice,
  InvoiceSchema,
  InvoiceStatus,
} from '../src/modules/invoice/schemas/invoice.schema';
import {
  Organization,
  OrganizationSchema,
} from '../src/modules/organization/schemas/organization.schema';
import {
  Payment,
  PaymentProvider,
  PaymentSchema,
  PaymentStatus,
} from '../src/modules/payment/schemas/payment.schema';
import {
  isInvoiceCurrency,
  moneyScale,
  toMinor,
} from '../src/modules/invoice/invoice-money';

async function main() {
  const envFile = process.env.ENV_FILE ?? '.env';
  if (!process.env.MONGODB_URI && existsSync(envFile))
    process.loadEnvFile(envFile);
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is required');

  await mongoose.connect(uri, {
    dbName: process.env.DB_NAME || 'weblaud',
    autoIndex: false,
    autoCreate: false,
  });
  try {
    const projects = mongoose.model(ClientProject.name, ClientProjectSchema);
    const invoices = mongoose.model(Invoice.name, InvoiceSchema);
    const organizations = mongoose.model(Organization.name, OrganizationSchema);
    const payments = mongoose.model(Payment.name, PaymentSchema);
    const projectOwners = new Map(
      (await projects.find().select('organization').lean()).map((project) => [
        String(project._id),
        String(project.organization),
      ]),
    );
    let issues = 0;
    for await (const invoice of invoices
      .find()
      .select(
        'number project organization status currency lineItems subtotal discount tax total',
      )
      .lean()
      .cursor()) {
      const report = (reason: string) => {
        issues++;
        console.log(`${invoice._id} ${invoice.number} — ${reason}`);
      };
      if (
        projectOwners.get(String(invoice.project)) !==
        String(invoice.organization)
      )
        report('project and invoice organizations differ');
      if (invoice.status === InvoiceStatus.DRAFT) continue;
      const { currency } = invoice;
      if (!isInvoiceCurrency(currency)) {
        report('unrecognized currency');
        continue;
      }
      const lines = invoice.lineItems.reduce(
        (sum, line) =>
          sum + toMinor(line.amount ?? line.qty * line.unitPrice, currency),
        0,
      );
      if (
        lines !== toMinor(invoice.subtotal, currency) ||
        toMinor(invoice.subtotal, currency) -
          toMinor(invoice.discount ?? 0, currency) +
          toMinor(invoice.tax, currency) !==
          toMinor(invoice.total, currency) ||
        Math.abs(
          invoice.total -
            toMinor(invoice.total, currency) / moneyScale(currency),
        ) > 1e-8
      ) {
        report('issued totals require a precision review');
      }
    }
    const duplicateCodes = await organizations.aggregate<{
      _id: string;
      ids: string[];
    }>([
      { $match: { invoiceCode: { $gt: '' } } },
      {
        $group: {
          _id: '$invoiceCode',
          ids: { $push: '$_id' },
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
    ]);
    for (const { _id: code, ids } of duplicateCodes) {
      issues++;
      console.log(`Invoice code ${code} is shared by ${ids.join(', ')}`);
    }
    for await (const payment of payments
      .find({
        provider: PaymentProvider.STRIPE,
        status: PaymentStatus.SUCCEEDED,
        settledAt: { $exists: false },
      })
      .select('invoice providerRef')
      .lean()
      .cursor()) {
      issues++;
      console.log(
        `Invoice ${payment.invoice} has a legacy Stripe payment ${payment.providerRef} that needs reconciliation`,
      );
    }
    console.log(`${issues} invoice data issue(s) found`);
    if (issues) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Invoice audit failed',
  );
  process.exitCode = 1;
});
