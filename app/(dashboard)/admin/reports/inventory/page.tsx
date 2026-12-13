"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Header from "@/components/layout/Header";
import { Card } from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Modal from "@/components/ui/Modal";
import { formatPrice } from "@/lib/utils";
import { ChevronDown, ChevronRight, Pencil, Plus, Trash2 } from "lucide-react";
import toast from "react-hot-toast";

interface ProductOption {
  id: string;
  name: string;
  status: string;
  reportCode: string;
  familyCode: string | null;
  variantCode: string | null;
  stockQty: number;
}

interface ReportItem {
  id: string;
  categoryId: string;
  sortOrder: number;
  productId: string;
  productName: string;
  productCode: string;
  displayName: string;
  productStatus: string;
  stockQty: number;
  unitPrice: number;
  totalAmount: number;
}

interface ReportCategory {
  id: string;
  name: string;
  sortOrder: number;
  totalAmount: number;
  items: ReportItem[];
}

interface InventoryReportResponse {
  products: ProductOption[];
  categories: ReportCategory[];
  lastUnitPrices: Record<string, number>;
  displayNameMap: Record<string, string>;
}

interface AddItemFormState {
  productId: string;
  categoryId: string;
  displayName: string;
  unitPrice: string;
}

interface ProductSelectOption {
  productId: string;
  reportCode: string;
  displayName: string;
  variantsText: string;
  stockQty: number;
}

interface EditItemFormState {
  id: string;
  productCode: string;
  displayName: string;
  unitPrice: string;
}

type CategorySortKey = "displayName" | "stockQty" | "unitPrice" | "totalAmount";
type SortDirection = "asc" | "desc";

export default function InventoryReportPage() {
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [categories, setCategories] = useState<ReportCategory[]>([]);
  const [lastUnitPrices, setLastUnitPrices] = useState<Record<string, number>>({});
  const [displayNameMap, setDisplayNameMap] = useState<Record<string, string>>({});
  const [expandedCategoryIds, setExpandedCategoryIds] = useState<Record<string, boolean>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [isMutating, setIsMutating] = useState(false);
  const [isAddItemModalOpen, setIsAddItemModalOpen] = useState(false);
  const [isAddCategoryModalOpen, setIsAddCategoryModalOpen] = useState(false);
  const [isRenameCategoryModalOpen, setIsRenameCategoryModalOpen] = useState(false);
  const [isEditItemModalOpen, setIsEditItemModalOpen] = useState(false);
  const [sortByCategory, setSortByCategory] = useState<Record<string, { key: CategorySortKey; direction: SortDirection } | null>>({});
  const [newCategoryName, setNewCategoryName] = useState("");
  const [renameCategoryId, setRenameCategoryId] = useState("");
  const [renameCategoryName, setRenameCategoryName] = useState("");
  const [editItemForm, setEditItemForm] = useState<EditItemFormState>({
    id: "",
    productCode: "",
    displayName: "",
    unitPrice: "0",
  });
  const [addItemForm, setAddItemForm] = useState<AddItemFormState>({
    productId: "",
    categoryId: "",
    displayName: "",
    unitPrice: "0",
  });

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    try {
      const response = await window.fetch("/api/reports/inventory", { cache: "no-store" });
      if (!response.ok) throw new Error("Failed");

      const json: InventoryReportResponse = await response.json();
      const nextCategories = json.categories ?? [];
      setProducts(json.products ?? []);
      setCategories(nextCategories);
      setLastUnitPrices(json.lastUnitPrices ?? {});
      setDisplayNameMap(json.displayNameMap ?? {});
      setExpandedCategoryIds((current) => {
        const next = { ...current };
        for (const category of nextCategories) {
          if (next[category.id] === undefined) {
            next[category.id] = false;
          }
        }
        return next;
      });
      setSortByCategory((current) => {
        const next = { ...current };
        for (const category of nextCategories) {
          if (next[category.id] === undefined) {
            next[category.id] = null;
          }
        }
        return next;
      });
      setAddItemForm((current) => ({
        ...current,
        categoryId: current.categoryId || nextCategories[0]?.id || "",
      }));
    } catch {
      toast.error("Тайлан уншихад алдаа гарлаа");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const usedReportCodes = useMemo(() => {
    const codes = new Set<string>();
    for (const category of categories) {
      for (const item of category.items) {
        codes.add(item.productCode);
      }
    }
    return codes;
  }, [categories]);

  const availableProducts = useMemo<ProductSelectOption[]>(() => {
    const grouped = new Map<string, {
      representativeId: string;
      displayName: string;
      stockQty: number;
      variants: Set<string>;
    }>();

    for (const product of products) {
      if (usedReportCodes.has(product.reportCode)) continue;

      const current = grouped.get(product.reportCode);
      const variant = String(product.variantCode ?? "").trim();
      const displayName = displayNameMap[product.reportCode] ?? product.name;

      if (!current) {
        grouped.set(product.reportCode, {
          representativeId: product.id,
          displayName,
          stockQty: product.stockQty,
          variants: new Set(variant ? [variant] : []),
        });
        continue;
      }

      current.stockQty += product.stockQty;
      if (variant) current.variants.add(variant);
    }

    return Array.from(grouped.entries()).map(([reportCode, value]) => ({
      productId: value.representativeId,
      reportCode,
      displayName: value.displayName,
      stockQty: value.stockQty,
      variantsText: Array.from(value.variants).sort((a, b) => a.localeCompare(b)).join(", "),
    })).sort((a, b) => a.reportCode.localeCompare(b.reportCode));
  }, [products, usedReportCodes, displayNameMap]);

  const selectedProduct = useMemo(
    () => availableProducts.find((product) => product.productId === addItemForm.productId) ?? null,
    [availableProducts, addItemForm.productId]
  );

  const stockQtyByReportCode = useMemo(() => {
    const map: Record<string, number> = {};
    for (const product of products) {
      map[product.reportCode] = (map[product.reportCode] ?? 0) + Number(product.stockQty ?? 0);
    }
    return map;
  }, [products]);

  const categoryTotalById = useMemo(() => {
    const map: Record<string, number> = {};
    for (const category of categories) {
      map[category.id] = category.items.reduce((sum, item) => {
        const effectiveStockQty = stockQtyByReportCode[item.productCode] ?? Number(item.stockQty ?? 0);
        return sum + (effectiveStockQty * Number(item.unitPrice ?? 0));
      }, 0);
    }
    return map;
  }, [categories, stockQtyByReportCode]);

  const grandTotal = useMemo(
    () => categories.reduce((sum, category) => sum + Number(categoryTotalById[category.id] ?? 0), 0),
    [categories, categoryTotalById]
  );

  const getSortedItems = useCallback((category: ReportCategory) => {
    const sortState = sortByCategory[category.id];
    const baseItems = [...category.items];
    if (!sortState) {
      return baseItems.sort((a, b) => a.sortOrder - b.sortOrder);
    }

    return baseItems.sort((a, b) => {
      const directionFactor = sortState.direction === "asc" ? 1 : -1;
      if (sortState.key === "displayName") {
        const aValue = String(a.displayName || a.productName || "").toLowerCase();
        const bValue = String(b.displayName || b.productName || "").toLowerCase();
        return aValue.localeCompare(bValue, "mn", { sensitivity: "base" }) * directionFactor;
      }

      if (sortState.key === "stockQty") {
        const aValue = stockQtyByReportCode[a.productCode] ?? Number(a.stockQty ?? 0);
        const bValue = stockQtyByReportCode[b.productCode] ?? Number(b.stockQty ?? 0);
        return (aValue - bValue) * directionFactor;
      }

      if (sortState.key === "unitPrice") {
        const aValue = Number(a.unitPrice ?? 0);
        const bValue = Number(b.unitPrice ?? 0);
        return (aValue - bValue) * directionFactor;
      }

      const aTotal = (stockQtyByReportCode[a.productCode] ?? Number(a.stockQty ?? 0)) * Number(a.unitPrice ?? 0);
      const bTotal = (stockQtyByReportCode[b.productCode] ?? Number(b.stockQty ?? 0)) * Number(b.unitPrice ?? 0);
      return (aTotal - bTotal) * directionFactor;
    });
  }, [sortByCategory, stockQtyByReportCode]);

  const toggleCategorySort = useCallback((categoryId: string, key: CategorySortKey) => {
    setSortByCategory((current) => {
      const currentSort = current[categoryId];
      let nextSort: { key: CategorySortKey; direction: SortDirection };
      if (!currentSort || currentSort.key !== key) {
        nextSort = { key, direction: "desc" };
      } else {
        nextSort = {
          key,
          direction: currentSort.direction === "desc" ? "asc" : "desc",
        };
      }
      return {
        ...current,
        [categoryId]: nextSort,
      };
    });
  }, []);

  const getSortIndicator = useCallback((categoryId: string, key: CategorySortKey) => {
    const currentSort = sortByCategory[categoryId];
    if (!currentSort || currentSort.key !== key) return "";
    return currentSort.direction === "desc" ? " ↓" : " ↑";
  }, [sortByCategory]);

  const openAddItemModal = () => {
    const firstCategoryId = categories[0]?.id ?? "";
    setAddItemForm({
      productId: "",
      categoryId: firstCategoryId,
      displayName: "",
      unitPrice: "0",
    });
    setIsAddItemModalOpen(true);
  };

  const handleProductChange = (productId: string) => {
    const rememberedPrice = lastUnitPrices[productId];
    const selectedOption = availableProducts.find((entry) => entry.productId === productId);
    const rememberedDisplayName = selectedOption?.displayName ?? "";
    setAddItemForm((current) => ({
      ...current,
      productId,
      displayName: rememberedDisplayName,
      unitPrice: rememberedPrice === undefined ? current.unitPrice : String(rememberedPrice),
    }));
  };

  const handleAddCategory = useCallback(async () => {
    const name = newCategoryName.trim();
    if (!name) {
      toast.error("Ангиллын нэр оруулна уу");
      return;
    }

    setIsMutating(true);
    try {
      const response = await window.fetch("/api/reports/inventory/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });

      if (!response.ok) {
        const json = await response.json().catch(() => null);
        throw new Error(json?.error || "Failed");
      }

      setNewCategoryName("");
      setIsAddCategoryModalOpen(false);
      await fetchData();
      toast.success("Ангилал нэмэгдлээ");
    } catch (error) {
      if (error instanceof Error && error.message) {
        toast.error(error.message);
      } else {
        toast.error("Ангилал нэмэхэд алдаа гарлаа");
      }
    } finally {
      setIsMutating(false);
    }
  }, [fetchData, newCategoryName]);

  const openRenameCategoryModal = (category: ReportCategory) => {
    setRenameCategoryId(category.id);
    setRenameCategoryName(category.name);
    setIsRenameCategoryModalOpen(true);
  };

  const handleRenameCategory = useCallback(async () => {
    const name = renameCategoryName.trim();
    if (!renameCategoryId) {
      toast.error("Ангилал сонгоно уу");
      return;
    }
    if (!name) {
      toast.error("Ангиллын нэр оруулна уу");
      return;
    }

    setIsMutating(true);
    try {
      const response = await window.fetch("/api/reports/inventory/categories", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: renameCategoryId, name }),
      });

      if (!response.ok) {
        const json = await response.json().catch(() => null);
        throw new Error(json?.error || "Failed");
      }

      setIsRenameCategoryModalOpen(false);
      setRenameCategoryId("");
      setRenameCategoryName("");
      await fetchData();
      toast.success("Ангиллын нэр шинэчлэгдлээ");
    } catch (error) {
      if (error instanceof Error && error.message) {
        toast.error(error.message);
      } else {
        toast.error("Ангилал шинэчлэхэд алдаа гарлаа");
      }
    } finally {
      setIsMutating(false);
    }
  }, [fetchData, renameCategoryId, renameCategoryName]);

  const handleAddItem = useCallback(async () => {
    if (!addItemForm.productId) {
      toast.error("Бараа сонгоно уу");
      return;
    }
    if (!addItemForm.categoryId) {
      toast.error("Ангилал сонгоно уу");
      return;
    }

    const unitPrice = Number(addItemForm.unitPrice);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      toast.error("Зөв үнэ оруулна уу");
      return;
    }

    setIsMutating(true);
    try {
      const response = await window.fetch("/api/reports/inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          categoryId: addItemForm.categoryId,
          productId: addItemForm.productId,
          displayName: addItemForm.displayName.trim(),
          unitPrice,
        }),
      });

      if (!response.ok) {
        const json = await response.json().catch(() => null);
        throw new Error(json?.error || "Failed");
      }

      setIsAddItemModalOpen(false);
      await fetchData();
      toast.success("Бараа хадгалагдлаа");
    } catch (error) {
      if (error instanceof Error && error.message) {
        toast.error(error.message);
      } else {
        toast.error("Бараа хадгалахад алдаа гарлаа");
      }
    } finally {
      setIsMutating(false);
    }
  }, [addItemForm, fetchData]);

  const openEditItemModal = useCallback((item: ReportItem) => {
    setEditItemForm({
      id: item.id,
      productCode: item.productCode,
      displayName: item.displayName || item.productName,
      unitPrice: String(item.unitPrice ?? 0),
    });
    setIsEditItemModalOpen(true);
  }, []);

  const handleUpdateItemPrice = useCallback(async () => {
    if (!editItemForm.id) {
      toast.error("Мөр сонгоно уу");
      return;
    }

    const unitPrice = Number(editItemForm.unitPrice);
    const displayName = editItemForm.displayName.trim();
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      toast.error("Зөв үнэ оруулна уу");
      return;
    }
    if (!displayName) {
      toast.error("Display нэр оруулна уу");
      return;
    }

    setIsMutating(true);
    try {
      const response = await window.fetch("/api/reports/inventory", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: editItemForm.id, unitPrice, displayName }),
      });

      if (!response.ok) {
        const json = await response.json().catch(() => null);
        throw new Error(json?.error || "Failed");
      }

      setDisplayNameMap((current) => ({ ...current, [editItemForm.productCode]: displayName }));
      setCategories((current) =>
        current.map((category) => {
          const hasTarget = category.items.some((item) => item.id === editItemForm.id);
          const updatedItems = category.items.map((item) =>
            item.productCode === editItemForm.productCode
              ? { ...item, displayName }
              : item
          );
          if (!hasTarget) {
            return { ...category, items: updatedItems };
          }

          return {
            ...category,
            items: updatedItems.map((item) =>
              item.id === editItemForm.id
                ? { ...item, unitPrice, totalAmount: Number(item.stockQty ?? 0) * unitPrice }
                : item
            ),
          };
        })
      );
      setIsEditItemModalOpen(false);
      setEditItemForm({ id: "", productCode: "", displayName: "", unitPrice: "0" });
      toast.success("Мэдээлэл шинэчлэгдлээ");
    } catch (error) {
      if (error instanceof Error && error.message) {
        toast.error(error.message);
      } else {
        toast.error("Мэдээлэл хадгалахад алдаа гарлаа");
      }
    } finally {
      setIsMutating(false);
    }
  }, [editItemForm.displayName, editItemForm.id, editItemForm.productCode, editItemForm.unitPrice]);

  const handleRemoveItem = useCallback(async (id: string) => {
    const previousCategories = categories;
    setCategories((current) =>
      current.map((category) => {
        const target = category.items.find((item) => item.id === id);
        if (!target) return category;

        const nextItems = category.items
          .filter((item) => item.id !== id)
          .map((item) => ({
            ...item,
            sortOrder: item.sortOrder > target.sortOrder ? item.sortOrder - 1 : item.sortOrder,
          }));

        return {
          ...category,
          items: nextItems,
        };
      })
    );

    setIsMutating(true);
    try {
      const response = await window.fetch("/api/reports/inventory", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });

      if (!response.ok) throw new Error("Failed");
      toast.success("Бараа устгагдлаа");
    } catch {
      setCategories(previousCategories);
      toast.error("Мөр устгахад алдаа гарлаа");
    } finally {
      setIsMutating(false);
    }
  }, [categories]);

  return (
    <div>
      <Header title="Бараа материалын тайлан" subtitle="Ангиллаар барааны өртөг тооцоолох тайлан" />

      <div className="space-y-4 p-5">
        <Card>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" onClick={openAddItemModal} disabled={isLoading || categories.length === 0}>
              <Plus className="h-4 w-4" />
              Бараа нэмэх
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsAddCategoryModalOpen(true)}
              disabled={isLoading}
            >
              Ангилал нэмэх
            </Button>
          </div>
        </Card>

        {isLoading ? (
          <Card padding="none">
            <div className="p-12 text-center">
              <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
              <p className="mt-3 text-sm text-slate-400">Ачааллаж байна...</p>
            </div>
          </Card>
        ) : categories.length === 0 ? (
          <Card>
            <p className="text-sm text-slate-500">Эхлээд ангилал нэмнэ үү.</p>
          </Card>
        ) : (
          <Card padding="none">
            <div className="divide-y divide-slate-100">
              {categories.map((category, index) => {
                const isOpen = Boolean(expandedCategoryIds[category.id]);
                const sortedItems = getSortedItems(category);
                return (
                  <div key={category.id}>
                    <div className="flex items-center justify-between px-4 py-3 hover:bg-slate-50">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedCategoryIds((current) => ({
                            ...current,
                            [category.id]: !current[category.id],
                          }))
                        }
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        {isOpen ? (
                          <ChevronDown className="h-4 w-4 text-slate-500" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-slate-500" />
                        )}
                        <span className="truncate text-sm font-semibold text-slate-700">
                          {index + 1}. {category.name}
                        </span>
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500">
                          {category.items.length} бараа
                        </span>
                      </button>
                      <div className="ml-3 flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-800">{formatPrice(categoryTotalById[category.id] ?? 0)}</span>
                        <button
                          type="button"
                          onClick={() => openRenameCategoryModal(category)}
                          className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 transition hover:bg-slate-100"
                          aria-label="Ангиллын нэр солих"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {isOpen && (
                      <div className="overflow-x-auto border-t border-slate-100 bg-slate-50/40">
                        <table className="w-full min-w-[640px] text-sm">
                          <thead>
                            <tr className="border-b border-slate-100 bg-white text-xs font-semibold uppercase text-slate-400">
                              <th className="px-4 py-2 text-center">#</th>
                              <th className="px-4 py-2 text-left">
                                <button type="button" onClick={() => toggleCategorySort(category.id, "displayName")} className="inline-flex items-center gap-1">
                                  Бараа{getSortIndicator(category.id, "displayName")}
                                </button>
                              </th>
                              <th className="px-4 py-2 text-right">
                                <button type="button" onClick={() => toggleCategorySort(category.id, "stockQty")} className="inline-flex items-center gap-1">
                                  Тоо ширхэг{getSortIndicator(category.id, "stockQty")}
                                </button>
                              </th>
                              <th className="px-4 py-2 text-right">
                                <button type="button" onClick={() => toggleCategorySort(category.id, "unitPrice")} className="inline-flex items-center gap-1">
                                  Нэгж үнэ{getSortIndicator(category.id, "unitPrice")}
                                </button>
                              </th>
                              <th className="px-4 py-2 text-right">
                                <button type="button" onClick={() => toggleCategorySort(category.id, "totalAmount")} className="inline-flex items-center gap-1">
                                  Нийт{getSortIndicator(category.id, "totalAmount")}
                                </button>
                              </th>
                              <th className="px-4 py-2 text-center"></th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {sortedItems.length === 0 ? (
                              <tr>
                                <td colSpan={6} className="px-4 py-8 text-center text-sm text-slate-400">
                                  Бараа байхгүй байна
                                </td>
                              </tr>
                            ) : (
                              sortedItems.map((item, rowIndex) => (
                                <tr key={item.id} className="bg-white">
                                  <td className="px-4 py-1 text-center text-slate-400">{rowIndex + 1}</td>
                                  <td className="px-4 py-1 text-slate-500">
                                    <div className="text-sm font-semibold text-slate-700">
                                      {item.displayName || item.productName}
                                      <span className="ml-1 text-xs font-normal text-slate-400">(код: {item.productCode})</span>
                                    </div>
                                  </td>
                                  <td className="px-4 py-1 text-right text-slate-700">
                                    {stockQtyByReportCode[item.productCode] ?? item.stockQty}
                                  </td>
                                  <td className="px-4 py-1 text-right font-medium text-slate-700">
                                    {formatPrice(item.unitPrice)}
                                  </td>
                                  <td className="px-4 py-1 text-right font-semibold text-slate-800">
                                    {formatPrice((stockQtyByReportCode[item.productCode] ?? Number(item.stockQty ?? 0)) * Number(item.unitPrice ?? 0))}
                                  </td>
                                  <td className="px-4 py-1">
                                    <div className="flex items-center justify-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() => openEditItemModal(item)}
                                        className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 transition hover:bg-slate-100"
                                        disabled={isMutating}
                                        aria-label="Засах"
                                      >
                                        <Pencil className="h-4 w-4" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleRemoveItem(item.id)}
                                        className="rounded-lg border border-red-200 bg-red-50 p-1.5 text-red-600 transition hover:bg-red-100"
                                        disabled={isMutating}
                                        aria-label="Устгах"
                                      >
                                        <Trash2 className="h-4 w-4" />
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}

              <div className="flex items-center justify-end gap-3 bg-slate-50 px-4 py-3">
                <span className="text-sm font-semibold text-slate-600">Нийт дүн</span>
                <span className="text-base font-bold text-slate-800">{formatPrice(grandTotal)}</span>
              </div>
            </div>
          </Card>
        )}
      </div>

      <Modal
        isOpen={isAddCategoryModalOpen}
        onClose={() => {
          if (isMutating) return;
          setIsAddCategoryModalOpen(false);
        }}
        title="Ангилал нэмэх"
        size="sm"
        footer={(
          <>
            <Button type="button" variant="outline" onClick={() => setIsAddCategoryModalOpen(false)} disabled={isMutating}>
              Буцах
            </Button>
            <Button type="button" onClick={() => void handleAddCategory()} isLoading={isMutating}>
              Хадгалах
            </Button>
          </>
        )}
      >
        <div className="space-y-2">
          <label className="text-sm font-medium text-slate-700">Ангиллын нэр</label>
          <input
            type="text"
            value={newCategoryName}
            onChange={(e) => setNewCategoryName(e.target.value)}
            placeholder="Жишээ: Улирлын чанартай бараа"
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </Modal>

      <Modal
        isOpen={isRenameCategoryModalOpen}
        onClose={() => {
          if (isMutating) return;
          setIsRenameCategoryModalOpen(false);
        }}
        title="Ангиллын нэр солих"
        size="sm"
        footer={(
          <>
            <Button type="button" variant="outline" onClick={() => setIsRenameCategoryModalOpen(false)} disabled={isMutating}>
              Буцах
            </Button>
            <Button type="button" onClick={() => void handleRenameCategory()} isLoading={isMutating}>
              Хадгалах
            </Button>
          </>
        )}
      >
        <div className="space-y-2">
          <label className="text-sm font-medium text-slate-700">Ангиллын нэр</label>
          <input
            type="text"
            value={renameCategoryName}
            onChange={(e) => setRenameCategoryName(e.target.value)}
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </Modal>

      <Modal
        isOpen={isEditItemModalOpen}
        onClose={() => {
          if (isMutating) return;
          setIsEditItemModalOpen(false);
        }}
        title="Барааны мэдээлэл засах"
        size="sm"
        footer={(
          <>
            <Button type="button" variant="outline" onClick={() => setIsEditItemModalOpen(false)} disabled={isMutating}>
              Буцах
            </Button>
            <Button type="button" onClick={() => void handleUpdateItemPrice()} isLoading={isMutating}>
              Хадгалах
            </Button>
          </>
        )}
      >
        <div className="space-y-2">
          <label className="text-sm font-medium text-slate-700">Display нэр (Кирилл)</label>
          <input
            type="text"
            value={editItemForm.displayName}
            onChange={(e) => setEditItemForm((current) => ({ ...current, displayName: e.target.value }))}
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />

          <label className="text-sm font-medium text-slate-700">Нэгж үнэ</label>
          <input
            type="number"
            min="0"
            step="0.01"
            value={editItemForm.unitPrice}
            onChange={(e) => setEditItemForm((current) => ({ ...current, unitPrice: e.target.value }))}
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </Modal>

      <Modal
        isOpen={isAddItemModalOpen}
        onClose={() => {
          if (isMutating) return;
          setIsAddItemModalOpen(false);
        }}
        title="Бараа нэмэх"
        size="md"
        footer={(
          <>
            <Button type="button" variant="outline" onClick={() => setIsAddItemModalOpen(false)} disabled={isMutating}>
              Буцах
            </Button>
            <Button type="button" onClick={() => void handleAddItem()} isLoading={isMutating}>
              Хадгалах
            </Button>
          </>
        )}
      >
        <div className="grid gap-3">
          <div className="space-y-1">
            <label className="text-sm font-medium text-slate-700">Бараа сонгох</label>
            <select
              value={addItemForm.productId}
              onChange={(e) => handleProductChange(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">Сонгох</option>
              {availableProducts.map((product) => (
                <option key={product.reportCode} value={product.productId}>
                  {product.reportCode} | {product.displayName} {product.variantsText ? `| ${product.variantsText}` : ""} | Үлдэгдэл: {product.stockQty}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-sm font-medium text-slate-700">Display нэр (Кирилл)</label>
            <input
              type="text"
              value={addItemForm.displayName}
              onChange={(e) => setAddItemForm((current) => ({ ...current, displayName: e.target.value }))}
              placeholder="Жишээ: Өлгүүртэй гутлын тавиур"
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="space-y-1">
            <label className="text-sm font-medium text-slate-700">Аль ангилалд оруулах</label>
            <select
              value={addItemForm.categoryId}
              onChange={(e) => setAddItemForm((current) => ({ ...current, categoryId: e.target.value }))}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              {categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-sm font-medium text-slate-700">Тоо ширхэг</label>
            <input
              type="text"
              value={selectedProduct ? String(selectedProduct.stockQty) : "-"}
              readOnly
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700"
            />
          </div>

          <div className="space-y-1">
            <label className="text-sm font-medium text-slate-700">Нэгж үнэ</label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={addItemForm.unitPrice}
              onChange={(e) => setAddItemForm((current) => ({ ...current, unitPrice: e.target.value }))}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}
