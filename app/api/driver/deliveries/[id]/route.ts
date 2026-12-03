import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";

interface Params {
  id: string;
}

const DRIVER_STATUS_VALUES = new Set(["DELIVERED", "LATE_DELIVERED", "RETURNED", "CANCELLED"]);
const STOCK_CONSUMING_STATUSES = new Set(["DELIVERED"]);
const RESERVED_ASSIGNMENT_STATUSES = ["CONFIRMED", "SHIPPED", "RETURNED"] as const;
const BUSINESS_TIME_ZONE = "Asia/Ulaanbaatar";

type DriverReplaceItemInput = {
  orderItemId: string;
  replacementProductId: string;
};

function startOfDay(date: Date): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BUSINESS_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const year = Number(parts.find((part) => part.type === "year")?.value ?? "0");
  const month = Number(parts.find((part) => part.type === "month")?.value ?? "1");
  const day = Number(parts.find((part) => part.type === "day")?.value ?? "1");

  const utcMidnight = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
  const tzAtUtcMidnight = new Date(utcMidnight.toLocaleString("en-US", { timeZone: BUSINESS_TIME_ZONE }));
  const offsetMs = tzAtUtcMidnight.getTime() - utcMidnight.getTime();
  return new Date(utcMidnight.getTime() - offsetMs);
}

function nextDay(date: Date): Date {
  return new Date(date.getTime() + 24 * 60 * 60 * 1000);
}

function isPreviousBusinessDay(date: Date | null | undefined, now = new Date()): boolean {
  if (!date) return false;
  const todayStart = startOfDay(now);
  const yesterdayStart = new Date(todayStart.getTime() - 24 * 60 * 60 * 1000);
  return date >= yesterdayStart && date < todayStart;
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<Params> }) {
  try {
    const { id } = await params;

    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Нэвтрэх шаардлагатай" }, { status: 401 });
    }

    const role = String(session.user.role ?? "").toUpperCase();
    if (role !== "DRIVER") {
      return NextResponse.json({ error: "Зөвхөн жолооч хандах боломжтой" }, { status: 403 });
    }

    const body = await req.json();
    const nextStatusInput = String(body.status ?? "").trim().toUpperCase();
    const appendedNote = String(body.appendNote ?? "").trim();
    const replaceItems: DriverReplaceItemInput[] = Array.isArray(body.replaceItems)
      ? body.replaceItems
          .map((entry: any): DriverReplaceItemInput => ({
            orderItemId: String(entry?.orderItemId ?? "").trim(),
            replacementProductId: String(entry?.replacementProductId ?? "").trim(),
          }))
          .filter((entry: DriverReplaceItemInput) => entry.orderItemId.length > 0 && entry.replacementProductId.length > 0)
      : [];

    const isLateDelivered = nextStatusInput === "LATE_DELIVERED";

    const updatedOrder = await prisma.$transaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: {
          id,
          assignedToId: session.user.id,
        },
        include: {
          items: {
            select: {
              id: true,
              productId: true,
              name: true,
              qty: true,
              unitPrice: true,
              discount: true,
              tax: true,
              total: true,
              product: {
                select: {
                  id: true,
                  name: true,
                  sku: true,
                  barcode: true,
                },
              },
            },
          },
          delivery: {
            include: {
              timeSlot: true,
            },
          },
          assignedTo: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });

      if (!order) {
        throw new Error("NOT_FOUND");
      }

      const previousStatus = String(order.status).toUpperCase();
      const requestedStatus = nextStatusInput || previousStatus;
      const nextStatus = isLateDelivered ? "DELIVERED" : requestedStatus;
      const didStatusChange = previousStatus !== nextStatus;

      if ((nextStatus === "RETURNED" || nextStatus === "CANCELLED") && !appendedNote) {
        throw new Error("NOTE_REQUIRED");
      }

      if (didStatusChange && !DRIVER_STATUS_VALUES.has(nextStatusInput)) {
        throw new Error("INVALID_STATUS");
      }
      const isDeliveredOrCancelled = previousStatus === "DELIVERED" || previousStatus === "CANCELLED";
      const statusAnchorDate = order.delivery?.timeSlot?.date ?? order.updatedAt;

      if (isDeliveredOrCancelled && isPreviousBusinessDay(statusAnchorDate)) {
        throw new Error("CHANGE_NOT_ALLOWED");
      }

      const shouldDeduct = !STOCK_CONSUMING_STATUSES.has(previousStatus) && STOCK_CONSUMING_STATUSES.has(nextStatus);
      const shouldRestore = STOCK_CONSUMING_STATUSES.has(previousStatus) && !STOCK_CONSUMING_STATUSES.has(nextStatus);

      if (!didStatusChange && !appendedNote && replaceItems.length === 0) {
        return order;
      }

      const now = new Date();
      const updateData: Prisma.OrderUpdateInput = {};

      if (didStatusChange) {
        updateData.status = nextStatus as any;
      }

      if (appendedNote) {
        const previousNotes = (order.notes ?? "").trim();
        updateData.notes = previousNotes ? `${previousNotes},\n${appendedNote}` : appendedNote;
      }

      // Keep status changes on today's business date; rollover will move them at day boundary.
      const scheduledDate = startOfDay(now);

      const driverAgent = await tx.deliveryAgent.findUnique({
        where: { userId: session.user.id },
        select: { id: true },
      });

      if (!driverAgent) {
        throw new Error("DRIVER_AGENT_NOT_FOUND");
      }

      const timeSlot = await tx.timeSlot.create({
        data: {
          date: scheduledDate,
          startTime: "09:00",
          endTime: "21:00",
          maxOrders: 100,
          bookedCount: 0,
          isActive: true,
        },
        select: { id: true },
      });

      await tx.deliveryAssignment.upsert({
        where: { orderId: order.id },
        update: {
          agentId: driverAgent.id,
          timeSlotId: timeSlot.id,
          status: nextStatus,
          notes: isLateDelivered ? "Орой хүргэсэн" : undefined,
        },
        create: {
          orderId: order.id,
          agentId: driverAgent.id,
          timeSlotId: timeSlot.id,
          status: nextStatus,
          notes: isLateDelivered ? "Орой хүргэсэн" : null,
        },
      });

      const effectiveItems = order.items.map((item) => ({
        id: item.id,
        productId: item.productId,
        name: item.name,
        qty: item.qty,
        unitPrice: Number(item.unitPrice),
        discount: Number(item.discount),
        tax: Number(item.tax),
        total: Number(item.total),
        familyCode: item.product?.sku ?? null,
        variantCode: item.product?.barcode ?? null,
      }));

      const replacementChanges: Array<{
        orderItemId: string;
        fromProductId: string;
        fromName: string;
        fromVariantCode: string | null;
        toProductId: string;
        toName: string;
        toVariantCode: string | null;
      }> = [];

      const auditChanges: Prisma.OrderAuditLogCreateWithoutOrderInput[] = [];

      if (replaceItems.length > 0) {
        const replacementsByOrderItemId = new Map<string, string>();
        const targetProductIdSet = new Set<string>();
        for (const entry of replaceItems) {
          replacementsByOrderItemId.set(entry.orderItemId, entry.replacementProductId);
          targetProductIdSet.add(entry.replacementProductId);
        }
        const targetProductIds = Array.from(targetProductIdSet);
        const targetProducts = await tx.product.findMany({
          where: {
            id: { in: targetProductIds },
          },
          select: {
            id: true,
            name: true,
            sku: true,
            barcode: true,
          },
        });
        const targetProductMap = new Map(targetProducts.map((product) => [product.id, product]));

        for (const item of effectiveItems) {
          const replacementProductId = replacementsByOrderItemId.get(item.id);
          if (!replacementProductId || replacementProductId === item.productId) {
            continue;
          }

          const replacementProduct = targetProductMap.get(replacementProductId);
          if (!replacementProduct) {
            throw new Error("REPLACEMENT_PRODUCT_NOT_FOUND");
          }

          const familyCode = (item.familyCode ?? "").trim();
          const replacementFamilyCode = String(replacementProduct.sku ?? "").trim();
          if (!familyCode || !replacementFamilyCode || familyCode !== replacementFamilyCode) {
            throw new Error("REPLACEMENT_FAMILY_MISMATCH");
          }

          item.productId = replacementProduct.id;
          item.name = replacementProduct.name;
          item.variantCode = replacementProduct.barcode ?? null;

          replacementChanges.push({
            orderItemId: item.id,
            fromProductId: order.items.find((entry) => entry.id === item.id)?.productId ?? "",
            fromName: order.items.find((entry) => entry.id === item.id)?.name ?? item.name,
            fromVariantCode: order.items.find((entry) => entry.id === item.id)?.product?.barcode ?? null,
            toProductId: replacementProduct.id,
            toName: replacementProduct.name,
            toVariantCode: replacementProduct.barcode ?? null,
          });
        }

        const shouldValidateReservedAvailability = !didStatusChange
          && RESERVED_ASSIGNMENT_STATUSES.includes(previousStatus as (typeof RESERVED_ASSIGNMENT_STATUSES)[number])
          && replacementChanges.length > 0;

        if (shouldValidateReservedAvailability) {
          const previousByProduct = new Map<string, { qty: number; name: string }>();
          for (const item of order.items) {
            const prev = previousByProduct.get(item.productId);
            previousByProduct.set(item.productId, {
              qty: (prev?.qty ?? 0) + item.qty,
              name: item.name,
            });
          }

          const nextByProduct = new Map<string, { qty: number; name: string }>();
          for (const item of effectiveItems) {
            const prev = nextByProduct.get(item.productId);
            nextByProduct.set(item.productId, {
              qty: (prev?.qty ?? 0) + item.qty,
              name: item.name,
            });
          }

          const allProductIds = Array.from(new Set([
            ...Array.from(previousByProduct.keys()),
            ...Array.from(nextByProduct.keys()),
          ]));

          const [driverStockRows, reservedRows] = await Promise.all([
            tx.driverStock.findMany({
              where: {
                driverId: session.user.id,
                productId: { in: allProductIds },
              },
              select: {
                productId: true,
                quantity: true,
              },
            }),
            tx.orderItem.groupBy({
              by: ["productId"],
              where: {
                productId: { in: allProductIds },
                order: {
                  assignedToId: session.user.id,
                  id: { not: order.id },
                  status: { in: [...RESERVED_ASSIGNMENT_STATUSES] },
                },
              },
              _sum: {
                qty: true,
              },
            }),
          ]);

          const stockByProduct = new Map(driverStockRows.map((row) => [row.productId, Number(row.quantity ?? 0)]));
          const reservedByProduct = new Map(reservedRows.map((row) => [row.productId, Number(row._sum.qty ?? 0)]));

          for (const productId of allProductIds) {
            const previousQty = previousByProduct.get(productId)?.qty ?? 0;
            const nextQty = nextByProduct.get(productId)?.qty ?? 0;
            const delta = nextQty - previousQty;
            if (delta <= 0) continue;

            const requiredName = nextByProduct.get(productId)?.name ?? previousByProduct.get(productId)?.name ?? "Бараа";
            const availableQty = Math.max(0, (stockByProduct.get(productId) ?? 0) - (reservedByProduct.get(productId) ?? 0));
            if (availableQty < delta) {
              throw new Error(`INSUFFICIENT_DRIVER_STOCK:${requiredName}`);
            }
          }
        }

        for (const change of replacementChanges) {
          await tx.orderItem.update({
            where: {
              id: change.orderItemId,
            },
            data: {
              productId: change.toProductId,
              name: change.toName,
            },
          });
        }
      }

      const shouldRebalanceDeliveredStock = !didStatusChange
        && previousStatus === "DELIVERED"
        && replacementChanges.length > 0;

      if (shouldRebalanceDeliveredStock) {
        const previousByProduct = new Map<string, { qty: number; name: string }>();
        for (const item of order.items) {
          const prev = previousByProduct.get(item.productId);
          previousByProduct.set(item.productId, {
            qty: (prev?.qty ?? 0) + item.qty,
            name: item.name,
          });
        }

        const nextByProduct = new Map<string, { qty: number; name: string }>();
        for (const item of effectiveItems) {
          const prev = nextByProduct.get(item.productId);
          nextByProduct.set(item.productId, {
            qty: (prev?.qty ?? 0) + item.qty,
            name: item.name,
          });
        }

        const allProductIds = Array.from(new Set([
          ...Array.from(previousByProduct.keys()),
          ...Array.from(nextByProduct.keys()),
        ]));

        const [driverStockRows, reservedRows] = await Promise.all([
          tx.driverStock.findMany({
            where: {
              driverId: session.user.id,
              productId: { in: allProductIds },
            },
            select: {
              productId: true,
              quantity: true,
            },
          }),
          tx.orderItem.groupBy({
            by: ["productId"],
            where: {
              productId: { in: allProductIds },
              order: {
                assignedToId: session.user.id,
                id: { not: order.id },
                status: { in: [...RESERVED_ASSIGNMENT_STATUSES] },
              },
            },
            _sum: {
              qty: true,
            },
          }),
        ]);

        const stockByProduct = new Map(driverStockRows.map((row) => [row.productId, Number(row.quantity ?? 0)]));
        const reservedByProduct = new Map(reservedRows.map((row) => [row.productId, Number(row._sum.qty ?? 0)]));

        const deductedItems: Array<{ productId: string; name: string; qty: number }> = [];
        const restoredItems: Array<{ productId: string; name: string; qty: number }> = [];

        for (const productId of allProductIds) {
          const previousQty = previousByProduct.get(productId)?.qty ?? 0;
          const nextQty = nextByProduct.get(productId)?.qty ?? 0;
          const delta = nextQty - previousQty;

          if (delta > 0) {
            const requiredName = nextByProduct.get(productId)?.name ?? previousByProduct.get(productId)?.name ?? "Бараа";
            const availableQty = Math.max(0, (stockByProduct.get(productId) ?? 0) - (reservedByProduct.get(productId) ?? 0));
            if (availableQty < delta) {
              throw new Error(`INSUFFICIENT_DRIVER_STOCK:${requiredName}`);
            }

            const updateResult = await tx.driverStock.updateMany({
              where: {
                driverId: session.user.id,
                productId,
                quantity: { gte: delta },
              },
              data: {
                quantity: { decrement: delta },
              },
            });

            if (updateResult.count === 0) {
              throw new Error(`INSUFFICIENT_DRIVER_STOCK:${requiredName}`);
            }

            deductedItems.push({ productId, name: requiredName, qty: delta });
          } else if (delta < 0) {
            const restoreQty = Math.abs(delta);
            const restoreName = previousByProduct.get(productId)?.name ?? nextByProduct.get(productId)?.name ?? "Бараа";
            await tx.driverStock.upsert({
              where: {
                driverId_productId: {
                  driverId: session.user.id,
                  productId,
                },
              },
              update: {
                quantity: { increment: restoreQty },
              },
              create: {
                driverId: session.user.id,
                productId,
                quantity: restoreQty,
              },
            });

            restoredItems.push({ productId, name: restoreName, qty: restoreQty });
          }
        }

        if (deductedItems.length > 0) {
          auditChanges.push({
            user: { connect: { id: session.user.id } },
            action: "DRIVER_STOCK_DEDUCTED",
            oldValue: null,
            newValue: JSON.stringify({
              driverId: session.user.id,
              driverName: order.assignedTo?.name ?? session.user.name ?? null,
              reason: "delivered_items_changed",
              items: deductedItems,
            }),
          });
        }

        if (restoredItems.length > 0) {
          auditChanges.push({
            user: { connect: { id: session.user.id } },
            action: "DRIVER_STOCK_RESTORED",
            oldValue: null,
            newValue: JSON.stringify({
              driverId: session.user.id,
              driverName: order.assignedTo?.name ?? session.user.name ?? null,
              reason: "delivered_items_changed",
              items: restoredItems,
            }),
          });
        }
      }

      if (shouldDeduct) {
        const requiredByProduct = new Map<string, { qty: number; name: string }>();
        for (const item of effectiveItems) {
          const previous = requiredByProduct.get(item.productId);
          requiredByProduct.set(item.productId, {
            qty: (previous?.qty ?? 0) + item.qty,
            name: item.name,
          });
        }

        const requiredProductIds = Array.from(requiredByProduct.keys());
        const [driverStockRows, reservedRows] = await Promise.all([
          tx.driverStock.findMany({
            where: {
              driverId: session.user.id,
              productId: { in: requiredProductIds },
            },
            select: {
              productId: true,
              quantity: true,
            },
          }),
          tx.orderItem.groupBy({
            by: ["productId"],
            where: {
              productId: { in: requiredProductIds },
              order: {
                assignedToId: session.user.id,
                id: { not: order.id },
                status: { in: [...RESERVED_ASSIGNMENT_STATUSES] },
              },
            },
            _sum: {
              qty: true,
            },
          }),
        ]);

        const stockByProduct = new Map(driverStockRows.map((row) => [row.productId, Number(row.quantity ?? 0)]));
        const reservedByProduct = new Map(reservedRows.map((row) => [row.productId, Number(row._sum.qty ?? 0)]));

        for (const [productId, required] of Array.from(requiredByProduct.entries())) {
          const availableQty = Math.max(0, (stockByProduct.get(productId) ?? 0) - (reservedByProduct.get(productId) ?? 0));
          if (availableQty < required.qty) {
            throw new Error(`INSUFFICIENT_DRIVER_STOCK:${required.name}`);
          }

          const updateResult = await tx.driverStock.updateMany({
            where: {
              driverId: session.user.id,
              productId,
              quantity: { gte: required.qty },
            },
            data: {
              quantity: { decrement: required.qty },
            },
          });

          if (updateResult.count === 0) {
            throw new Error(`INSUFFICIENT_DRIVER_STOCK:${required.name}`);
          }
        }
      }

      if (shouldRestore) {
        for (const item of effectiveItems) {
          await tx.driverStock.upsert({
            where: {
              driverId_productId: {
                driverId: session.user.id,
                productId: item.productId,
              },
            },
            update: {
              quantity: {
                increment: item.qty,
              },
            },
            create: {
              driverId: session.user.id,
              productId: item.productId,
              quantity: item.qty,
            },
          });
        }
      }

      if (didStatusChange) {
        auditChanges.push({
          user: { connect: { id: session.user.id } },
          action: "STATUS_CHANGED",
          oldValue: previousStatus,
          newValue: nextStatus,
        });
      }

      if (replacementChanges.length > 0) {
        auditChanges.push({
          user: { connect: { id: session.user.id } },
          action: "ITEMS_REPLACED_BY_DRIVER",
          oldValue: null,
          newValue: JSON.stringify(
            replacementChanges.map((change) => ({
              fromProductId: change.fromProductId,
              fromName: change.fromName,
              fromVariantCode: change.fromVariantCode,
              toProductId: change.toProductId,
              toName: change.toName,
              toVariantCode: change.toVariantCode,
            })),
          ),
        });
      }

      if (isLateDelivered) {
        auditChanges.push({
          user: { connect: { id: session.user.id } },
          action: "LATE_DELIVERY_MARKED",
          oldValue: null,
          newValue: "Орой хүргэсэн",
        });
      }

      if (appendedNote) {
        auditChanges.push({
          user: { connect: { id: session.user.id } },
          action: "NOTE_ADDED",
          oldValue: null,
          newValue: appendedNote,
        });
      }

      if (shouldDeduct) {
        auditChanges.push({
          user: { connect: { id: session.user.id } },
          action: "DRIVER_STOCK_DEDUCTED",
          oldValue: null,
          newValue: JSON.stringify({
            driverId: session.user.id,
            driverName: order.assignedTo?.name ?? session.user.name ?? null,
            reason: "delivered",
            items: effectiveItems.map((item) => ({
              productId: item.productId,
              name: item.name,
              qty: item.qty,
            })),
          }),
        });
      }

      if (shouldRestore) {
        auditChanges.push({
          user: { connect: { id: session.user.id } },
          action: "DRIVER_STOCK_RESTORED",
          oldValue: null,
          newValue: JSON.stringify({
            driverId: session.user.id,
            driverName: order.assignedTo?.name ?? session.user.name ?? null,
            reason: nextStatus === "CANCELLED" ? "cancelled" : "released",
            items: effectiveItems.map((item) => ({
              productId: item.productId,
              name: item.name,
              qty: item.qty,
            })),
          }),
        });
      }

      return tx.order.update({
        where: { id: order.id },
        data: {
          ...updateData,
          auditLogs: {
            create: auditChanges,
          },
        },
        include: {
          customer: {
            select: {
              id: true,
              name: true,
              phone: true,
              address: true,
            },
          },
          items: {
            select: {
              id: true,
              name: true,
              qty: true,
              unitPrice: true,
            },
          },
          assignedTo: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });
    }, {
      maxWait: 45000,
      timeout: 45000,
    });

    return NextResponse.json(updatedOrder);
  } catch (error: any) {
    if (error instanceof Error && error.message === "NOTE_REQUIRED") {
      return NextResponse.json({ error: "Тайлбар заавал оруулна уу" }, { status: 400 });
    }

    if (error instanceof Error && error.message === "INVALID_STATUS") {
      return NextResponse.json({ error: "Буруу төлөв" }, { status: 400 });
    }

    if (error instanceof Error && error.message === "NOT_FOUND") {
      return NextResponse.json({ error: "Захиалга олдсонгүй" }, { status: 404 });
    }

    if (error instanceof Error && error.message === "CHANGE_NOT_ALLOWED") {
      return NextResponse.json({ error: "Солих боломжгүй" }, { status: 403 });
    }

    if (error instanceof Error && error.message === "DRIVER_AGENT_NOT_FOUND") {
      return NextResponse.json({ error: "Жолоочийн хүргэлтийн профайл олдсонгүй" }, { status: 400 });
    }

    if (error instanceof Error && error.message === "REPLACEMENT_PRODUCT_NOT_FOUND") {
      return NextResponse.json({ error: "Солих бараа олдсонгүй" }, { status: 400 });
    }

    if (error instanceof Error && error.message === "REPLACEMENT_FAMILY_MISMATCH") {
      return NextResponse.json({ error: "Ижил төрлийн бараагаар л солих боломжтой" }, { status: 400 });
    }

    if (error instanceof Error && error.message.startsWith("INSUFFICIENT_DRIVER_STOCK:")) {
      const productName = error.message.split(":").slice(1).join(":") || "Бараа";
      return NextResponse.json({ error: `${productName} бараа дууссан байна` }, { status: 400 });
    }

    console.error(error);
    return NextResponse.json({ error: "Алдаа гарлаа" }, { status: 500 });
  }
}
