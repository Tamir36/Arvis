import { prisma } from "@/lib/db";
import { auth } from "@/lib/auth";
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import {
  ensureReportProductDisplayNameTable,
  getReportProductDisplayNameMap,
  toReportCode,
  upsertReportProductDisplayName,
} from "@/lib/report-product-display";

const createItemSchema = z.object({
  categoryId: z.string().min(1),
  productId: z.string().min(1),
  unitPrice: z.coerce.number().min(0).optional(),
  displayName: z.string().trim().min(1).optional(),
});

const updateItemSchema = z.object({
  id: z.string().min(1),
  unitPrice: z.coerce.number().min(0).optional(),
  displayName: z.string().trim().min(1).optional(),
});

const deleteItemSchema = z.object({
  id: z.string().min(1),
});

function toNumber(value: Prisma.Decimal | number | string | null | undefined): number {
  if (value == null) return 0;
  return Number(value);
}

async function requireAdmin() {
  const session = await auth();
  if (!session?.user?.id || session.user.role !== "ADMIN") {
    return null;
  }

  return session;
}

async function getNextSortOrder(categoryId: string): Promise<number> {
  const maxSortOrder = await prisma.inventoryReportItem.aggregate({
    where: { categoryId, isArchived: false },
    _max: { sortOrder: true },
  });
  return (maxSortOrder._max.sortOrder ?? 0) + 1;
}

async function normalizeCategorySortOrder(categoryId: string) {
  const items = await prisma.inventoryReportItem.findMany({
    where: {
      categoryId,
      isArchived: false,
    },
    select: { id: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });

  if (items.length === 0) return;

  await prisma.$transaction(
    items.map((item, index) =>
      prisma.inventoryReportItem.update({
        where: { id: item.id },
        data: { sortOrder: index + 1 },
      })
    )
  );
}

function mapProduct(product: {
  id: string;
  name: string;
  status: string;
  sku: string | null;
  barcode: string | null;
  inventory: { quantity: number } | null;
  driverStocks: Array<{ quantity: number }>;
}) {
  const stockQty = (product.inventory?.quantity ?? 0)
    + product.driverStocks.reduce((sum, stock) => sum + Number(stock.quantity ?? 0), 0);

  return {
    id: product.id,
    name: product.name,
    status: product.status,
    reportCode: toReportCode({
      id: product.id,
      sku: product.sku,
      barcode: product.barcode,
    }),
    familyCode: product.sku ?? null,
    variantCode: product.barcode ?? null,
    stockQty,
  };
}

function mapReportItem(item: {
  id: string;
  unitPrice: Prisma.Decimal;
  categoryId: string;
  sortOrder: number;
  product: {
    id: string;
    name: string;
    status: string;
    sku: string | null;
    barcode: string | null;
    inventory: { quantity: number } | null;
    driverStocks: Array<{ quantity: number }>;
  };
}, displayNameMap: Record<string, string>) {
  const product = mapProduct(item.product);
  const unitPrice = toNumber(item.unitPrice);

  return {
    id: item.id,
    categoryId: item.categoryId,
    sortOrder: item.sortOrder,
    productId: product.id,
    productName: product.name,
    productCode: product.reportCode,
    displayName: displayNameMap[product.reportCode] ?? product.name,
    productStatus: product.status,
    stockQty: product.stockQty,
    unitPrice,
    totalAmount: product.stockQty * unitPrice,
  };
}

export async function GET() {
  try {
    const session = await requireAdmin();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    await ensureReportProductDisplayNameTable();

    const [products, categories, allPriceItems, displayNameMap] = await Promise.all([
      prisma.product.findMany({
        select: {
          id: true,
          name: true,
          status: true,
          sku: true,
          barcode: true,
          inventory: { select: { quantity: true } },
          driverStocks: {
            where: {
              driver: {
                role: "DRIVER",
                isActive: true,
              },
            },
            select: { quantity: true },
          },
        },
        orderBy: { name: "asc" },
      }),
      prisma.inventoryReportCategory.findMany({
        where: { isArchived: false },
        include: {
          items: {
            where: { isArchived: false },
            include: {
              product: {
                select: {
                  id: true,
                  name: true,
                  status: true,
                  sku: true,
                  barcode: true,
                  inventory: { select: { quantity: true } },
                  driverStocks: {
                    where: {
                      driver: {
                        role: "DRIVER",
                        isActive: true,
                      },
                    },
                    select: { quantity: true },
                  },
                },
              },
            },
            orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
          },
        },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      }),
      prisma.inventoryReportItem.findMany({
        select: {
          productId: true,
          unitPrice: true,
          updatedAt: true,
        },
        orderBy: { updatedAt: "desc" },
      }),
      getReportProductDisplayNameMap(),
    ]);

    const lastUnitPrices: Record<string, number> = {};
    for (const row of allPriceItems) {
      if (lastUnitPrices[row.productId] === undefined) {
        lastUnitPrices[row.productId] = toNumber(row.unitPrice);
      }
    }

    return NextResponse.json({
      products: products.map(mapProduct),
      categories: categories.map((category) => {
        const items = category.items.map((item) => mapReportItem(item, displayNameMap));
        const totalAmount = items.reduce((sum, item) => sum + Number(item.totalAmount ?? 0), 0);
        return {
          id: category.id,
          name: category.name,
          sortOrder: category.sortOrder,
          totalAmount,
          items,
        };
      }),
      lastUnitPrices,
      displayNameMap,
    });
  } catch (error) {
    console.error("Inventory report GET error:", error);
    return NextResponse.json({ error: "Алдаа гарлаа" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireAdmin();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const body = await req.json();
    const parsed = createItemSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Мэдээлэл буруу байна" }, { status: 400 });
    }

    const { categoryId, productId, unitPrice, displayName } = parsed.data;

    await ensureReportProductDisplayNameTable();

    const category = await prisma.inventoryReportCategory.findFirst({
      where: { id: categoryId, isArchived: false },
      select: { id: true },
    });
    if (!category) {
      return NextResponse.json({ error: "Ангилал олдсонгүй" }, { status: 404 });
    }

    const itemInclude = {
      product: {
        select: {
          id: true,
          name: true,
          status: true,
          sku: true,
          barcode: true,
          inventory: { select: { quantity: true } },
          driverStocks: {
            where: {
              driver: {
                role: "DRIVER",
                isActive: true,
              },
            },
            select: { quantity: true },
          },
        },
      },
    } as const;

    const existingTargetActive = await prisma.inventoryReportItem.findFirst({
      where: { categoryId, productId, isArchived: false },
      include: itemInclude,
    });

    if (existingTargetActive) {
      const reportCode = toReportCode({
        id: existingTargetActive.product.id,
        sku: existingTargetActive.product.sku,
        barcode: existingTargetActive.product.barcode,
      });
      if (displayName) {
        await upsertReportProductDisplayName(reportCode, displayName);
      }
      const item = unitPrice === undefined
        ? existingTargetActive
        : await prisma.inventoryReportItem.update({
          where: { id: existingTargetActive.id },
          data: { unitPrice: new Prisma.Decimal(unitPrice) },
          include: itemInclude,
        });
      const displayNameMap = displayName ? { [reportCode]: displayName } : await getReportProductDisplayNameMap();
      return NextResponse.json({ item: mapReportItem(item, displayNameMap) }, { status: 201 });
    }

    const existingActive = await prisma.inventoryReportItem.findFirst({
      where: { productId, isArchived: false },
      include: itemInclude,
    });

    if (existingActive) {
      const reportCode = toReportCode({
        id: existingActive.product.id,
        sku: existingActive.product.sku,
        barcode: existingActive.product.barcode,
      });
      if (displayName) {
        await upsertReportProductDisplayName(reportCode, displayName);
      }
      const nextSortOrder = await getNextSortOrder(categoryId);
      const previousCategoryId = existingActive.categoryId;
      const item = await prisma.inventoryReportItem.update({
        where: { id: existingActive.id },
        data: {
          categoryId,
          sortOrder: nextSortOrder,
          unitPrice: unitPrice === undefined
            ? existingActive.unitPrice
            : new Prisma.Decimal(unitPrice),
          isArchived: false,
        },
        include: itemInclude,
      });
      if (previousCategoryId !== categoryId) {
        await normalizeCategorySortOrder(previousCategoryId);
      }
      const displayNameMap = displayName ? { [reportCode]: displayName } : await getReportProductDisplayNameMap();
      return NextResponse.json({ item: mapReportItem(item, displayNameMap) }, { status: 201 });
    }

    const existingTargetArchived = await prisma.inventoryReportItem.findFirst({
      where: { categoryId, productId, isArchived: true },
      include: itemInclude,
    });

    if (existingTargetArchived) {
      const reportCode = toReportCode({
        id: existingTargetArchived.product.id,
        sku: existingTargetArchived.product.sku,
        barcode: existingTargetArchived.product.barcode,
      });
      if (displayName) {
        await upsertReportProductDisplayName(reportCode, displayName);
      }
      const nextSortOrder = await getNextSortOrder(categoryId);
      const item = await prisma.inventoryReportItem.update({
        where: { id: existingTargetArchived.id },
        data: {
          isArchived: false,
          sortOrder: nextSortOrder,
          unitPrice: unitPrice === undefined
            ? existingTargetArchived.unitPrice
            : new Prisma.Decimal(unitPrice),
        },
        include: itemInclude,
      });
      const displayNameMap = displayName ? { [reportCode]: displayName } : await getReportProductDisplayNameMap();
      return NextResponse.json({ item: mapReportItem(item, displayNameMap) }, { status: 201 });
    }

    const lastKnownPrice = await prisma.inventoryReportItem.findFirst({
      where: { productId },
      select: { unitPrice: true },
      orderBy: { updatedAt: "desc" },
    });

    const item = await prisma.inventoryReportItem.create({
      data: {
        categoryId,
        productId,
        sortOrder: await getNextSortOrder(categoryId),
        unitPrice: new Prisma.Decimal(unitPrice ?? toNumber(lastKnownPrice?.unitPrice ?? 0)),
      },
      include: itemInclude,
    });

    const reportCode = toReportCode({
      id: item.product.id,
      sku: item.product.sku,
      barcode: item.product.barcode,
    });
    if (displayName) {
      await upsertReportProductDisplayName(reportCode, displayName);
    }

    const displayNameMap = displayName ? { [reportCode]: displayName } : await getReportProductDisplayNameMap();
    return NextResponse.json({ item: mapReportItem(item, displayNameMap) }, { status: 201 });
  } catch (error) {
    console.error("Inventory report POST error:", error);
    return NextResponse.json({ error: "Алдаа гарлаа" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const session = await requireAdmin();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    await ensureReportProductDisplayNameTable();

    const body = await req.json();
    const parsed = updateItemSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Мэдээлэл буруу байна" }, { status: 400 });
    }

    if (parsed.data.unitPrice === undefined && parsed.data.displayName === undefined) {
      return NextResponse.json({ error: "Өөрчлөх утга дутуу байна" }, { status: 400 });
    }

    const itemSnapshot = await prisma.inventoryReportItem.findUnique({
      where: { id: parsed.data.id },
      select: {
        id: true,
        isArchived: true,
      },
    });

    if (!itemSnapshot || itemSnapshot.isArchived) {
      return NextResponse.json({ error: "Мөр олдсонгүй" }, { status: 404 });
    }

    if (parsed.data.unitPrice !== undefined) {
      await prisma.inventoryReportItem.update({
        where: { id: parsed.data.id },
        data: {
          unitPrice: new Prisma.Decimal(parsed.data.unitPrice),
        },
      });
    }

    const item = await prisma.inventoryReportItem.findUnique({
      where: { id: parsed.data.id },
      include: {
        product: {
          select: {
            id: true,
            name: true,
            status: true,
            sku: true,
            barcode: true,
            inventory: { select: { quantity: true } },
            driverStocks: {
              where: {
                driver: {
                  role: "DRIVER",
                  isActive: true,
                },
              },
              select: { quantity: true },
            },
          },
        },
      },
    });

    if (!item) {
      return NextResponse.json({ error: "Мөр олдсонгүй" }, { status: 404 });
    }

    const reportCode = toReportCode({
      id: item.product.id,
      sku: item.product.sku,
      barcode: item.product.barcode,
    });
    if (parsed.data.displayName) {
      await upsertReportProductDisplayName(reportCode, parsed.data.displayName);
    }

    const displayNameMap = parsed.data.displayName
      ? { [reportCode]: parsed.data.displayName }
      : await getReportProductDisplayNameMap();
    return NextResponse.json({ item: mapReportItem(item, displayNameMap) });
  } catch (error) {
    console.error("Inventory report PATCH error:", error);
    return NextResponse.json({ error: "Алдаа гарлаа" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const session = await requireAdmin();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const body = await req.json();
    const parsed = deleteItemSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Мэдээлэл буруу байна" }, { status: 400 });
    }

    const existingItem = await prisma.inventoryReportItem.findUnique({
      where: { id: parsed.data.id },
      select: {
        id: true,
        categoryId: true,
        sortOrder: true,
        isArchived: true,
      },
    });

    if (!existingItem || existingItem.isArchived) {
      return NextResponse.json({ error: "Мөр олдсонгүй" }, { status: 404 });
    }

    await prisma.$transaction([
      prisma.inventoryReportItem.update({
        where: { id: parsed.data.id },
        data: { isArchived: true, sortOrder: 0 },
      }),
      prisma.inventoryReportItem.updateMany({
        where: {
          categoryId: existingItem.categoryId,
          isArchived: false,
          sortOrder: { gt: existingItem.sortOrder },
        },
        data: {
          sortOrder: { decrement: 1 },
        },
      }),
    ]);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Inventory report DELETE error:", error);
    return NextResponse.json({ error: "Алдаа гарлаа" }, { status: 500 });
  }
}
