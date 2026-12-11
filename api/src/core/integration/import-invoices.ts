export abstract class ImportInvoices {
  abstract destinations(institution: string): Promise<{ id: string }[]>;
  abstract paymentTargets(): Promise<{ cardId: string; month: string; remaining: number }[]>;
  abstract import(
    cardId: string,
    month: string,
    file: Express.Multer.File,
    password?: string,
    cpf?: string,
  ): Promise<{
    id: string;
    billMonth: string;
    status: string;
    version: number;
    replacesInvoiceId?: string | null;
    parsed: { warnings: string[] };
    reconciliation: { confidence: string }[];
  }>;
  abstract confirm(id: string, version: string): Promise<unknown>;
}
