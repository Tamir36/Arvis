import { prisma } from "@/lib/db";

export function toReportCode(input: { id: string; sku: string | null; barcode: string | null }): string {
  const sku = String(input.sku ?? "").trim();
  if (sku) return sku;
  const barcode = String(input.barcode ?? "").trim();
  if (barcode) return barcode;
  return input.id;
}

export async function ensureReportProductDisplayNameTable() {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS report_product_display_names (
      report_code VARCHAR(191) NOT NULL,
      display_name VARCHAR(191) NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      PRIMARY KEY (report_code)
    )
  `);
}

export async function getReportProductDisplayNameMap(): Promise<Record<string, string>> {
  const rows = await prisma.$queryRawUnsafe<Array<{ report_code: string; display_name: string }>>(
    "SELECT report_code, display_name FROM report_product_display_names",
  );

  const map: Record<string, string> = {};
  for (const row of rows) {
    const code = String(row.report_code ?? "").trim();
    const name = String(row.display_name ?? "").trim();
    if (!code || !name) continue;
    map[code] = name;
  }
  return map;
}

export async function upsertReportProductDisplayName(reportCode: string, displayName: string) {
  const code = String(reportCode ?? "").trim();
  const name = String(displayName ?? "").trim();
  if (!code || !name) return;

  await prisma.$executeRawUnsafe(
    `
      INSERT INTO report_product_display_names (report_code, display_name)
      VALUES (?, ?)
      ON DUPLICATE KEY UPDATE display_name = VALUES(display_name)
    `,
    code,
    name,
  );
}
