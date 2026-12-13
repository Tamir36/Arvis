import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

const createCategorySchema = z.object({
  name: z.string().trim().min(1),
});

const updateCategorySchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1),
});

async function requireAdmin() {
  const session = await auth();
  if (!session?.user?.id || session.user.role !== "ADMIN") {
    return null;
  }

  return session;
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireAdmin();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const body = await req.json();
    const parsed = createCategorySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Мэдээлэл буруу байна" }, { status: 400 });
    }

    const name = parsed.data.name.trim();

    const existing = await prisma.inventoryReportCategory.findFirst({
      where: {
        name,
        isArchived: false,
      },
      select: { id: true },
    });

    if (existing) {
      return NextResponse.json({ error: "Ийм ангилал аль хэдийн байна" }, { status: 409 });
    }

    const maxSortOrder = await prisma.inventoryReportCategory.aggregate({
      where: { isArchived: false },
      _max: { sortOrder: true },
    });

    const category = await prisma.inventoryReportCategory.create({
      data: {
        name,
        sortOrder: (maxSortOrder._max.sortOrder ?? -1) + 1,
      },
      select: {
        id: true,
        name: true,
        sortOrder: true,
      },
    });

    return NextResponse.json({ category }, { status: 201 });
  } catch (error) {
    console.error("Inventory report category POST error:", error);
    return NextResponse.json({ error: "Алдаа гарлаа" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const session = await requireAdmin();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
    }

    const body = await req.json();
    const parsed = updateCategorySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Мэдээлэл буруу байна" }, { status: 400 });
    }

    const id = parsed.data.id;
    const name = parsed.data.name.trim();

    const existing = await prisma.inventoryReportCategory.findFirst({
      where: {
        name,
        isArchived: false,
        NOT: { id },
      },
      select: { id: true },
    });

    if (existing) {
      return NextResponse.json({ error: "Ийм ангилал аль хэдийн байна" }, { status: 409 });
    }

    const updated = await prisma.inventoryReportCategory.updateMany({
      where: { id, isArchived: false },
      data: { name },
    });

    if (updated.count === 0) {
      return NextResponse.json({ error: "Ангилал олдсонгүй" }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Inventory report category PATCH error:", error);
    return NextResponse.json({ error: "Алдаа гарлаа" }, { status: 500 });
  }
}
