"use client"

import { useState, useEffect, useCallback } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import Link from "next/link"
import { Button } from "@/ui/button"
import { Card, CardContent } from "@/ui/card"
import { Badge } from "@/ui/badge"
import { Alert, AlertDescription } from "@/ui/alert"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/ui/table"
import { PageLoader } from "@/components/ui/page-loader"
import { Plus, Pencil, Check, Utensils, Megaphone, Image as ImageIcon } from "lucide-react"
import { cn, formatCurrency } from "@/lib/utils"
import { RestaurantBulkUploadDialog } from "./bulk-upload-dialog"
import Checkbox from "@/ui/checkbox-v2"
import { TwoStepDeleteButton, DeleteResultAlert, type TwoStepDeleteResult } from "@/components/seller/two-step-delete-dialog"

type FoodItem = {
  id: string
  name: string
  description: string | null
  price: number
  discount?: number
  images: any
  category: string
  isVeg: boolean
  isActive: boolean
  _count?: { orderItems: number }
}

export function RestaurantFoodsClient() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [foods, setFoods] = useState<FoodItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [deleteResult, setDeleteResult] = useState<TwoStepDeleteResult | null>(null)

  const loadFoods = useCallback((silent = false) => {
    if (!silent) setLoading(true)
    setLoadError(null)
    fetch("/api/restaurant-seller/foods")
      .then((r) => r.json())
      .then((json) => {
        if (json?.success) {
          setFoods(json.data)
        } else {
          setLoadError(json?.error || "Failed to load food menu.")
        }
      })
      .catch((err) => {
        console.error(err)
        setLoadError("Network error while loading food menu.")
      })
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    loadFoods()
    setSelectedIds(new Set())
  }, [loadFoods])

  const toggleSelectAll = () => {
    if (selectedIds.size === foods.length && foods.length > 0) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(foods.map((f) => f.id)))
    }
  }

  const toggleSelectOne = (id: string) => {
    const next = new Set(selectedIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelectedIds(next)
  }

  const handleCompletedDelete = async (res: TwoStepDeleteResult) => {
    setDeleteResult(res)
    setSelectedIds(new Set())
    loadFoods(true)
    router.refresh()
  }

  if (loading) return <PageLoader message="Loading menu items..." />

  const paramsSuccess = searchParams.get("success")

  return (
    <div className="container mx-auto p-6 space-y-6 animate-in fade-in duration-500">
      {paramsSuccess && (
        <Alert className="bg-emerald-50 border-emerald-200 text-emerald-800 rounded-2xl p-4 flex items-center gap-2">
          <Check className="h-5 w-5 text-emerald-600 shrink-0" />
          <AlertDescription className="font-semibold">{decodeURIComponent(paramsSuccess)}</AlertDescription>
        </Alert>
      )}

      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Food Menu</h1>
          <p className="text-muted-foreground mt-2">Manage your restaurant menu, dishes, categories, and prices</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <RestaurantBulkUploadDialog onImported={loadFoods} />
          <Button variant="outline" asChild className="rounded-xl border-emerald-600/30 text-emerald-700 hover:bg-emerald-50 font-bold shadow-sm">
            <Link href="/restaurant-seller/foods/bulk-image-upload">
              <ImageIcon className="mr-2 h-4 w-4 text-emerald-600" />
              Bulk Image Upload
            </Link>
          </Button>
          <Button asChild className="rounded-xl shadow-lg shadow-emerald-600/20 bg-emerald-600 hover:bg-emerald-700 text-white font-bold">
            <Link href="/restaurant-seller/foods/new">
              <Plus className="mr-2 h-4 w-4" /> Add Food Item
            </Link>
          </Button>
        </div>
      </div>

      {loadError && (
        <Alert variant="destructive" className="rounded-2xl">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}
      <DeleteResultAlert result={deleteResult} onDismiss={() => setDeleteResult(null)} />

      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900 rounded-2xl">
          <div className="flex items-center gap-3">
            <Badge className="rounded-full px-3 bg-emerald-600 text-white">
              {selectedIds.size} Selected
            </Badge>
            <p className="text-sm font-medium text-muted-foreground">
              dishes ready (dishes with customer orders will be skipped automatically)
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="rounded-xl"
              onClick={() => setSelectedIds(new Set())}
            >
              Deselect All
            </Button>
            <TwoStepDeleteButton
              endpoint="/api/restaurant-seller/foods"
              ids={Array.from(selectedIds)}
              entityLabel="Food Item"
              entityLabelPlural="Food Items"
              extraNote="Any dish that customers have already ordered will stay safe and will not be deleted."
              triggerText={`Delete Selected (${selectedIds.size})`}
              triggerClassName="rounded-xl shadow-lg shadow-destructive/10"
              onSuccess={handleCompletedDelete}
            />
          </div>
        </div>
      )}

      <Card className="rounded-3xl shadow-2xl border-none overflow-hidden bg-background">
        <CardContent className="p-0">
          <Table>
            <TableHeader className="bg-muted/40">
              <TableRow className="hover:bg-transparent border-b-muted/20">
                <TableHead className="w-[48px] pl-6 py-5">
                  <Checkbox
                    checked={foods.length > 0 && selectedIds.size === foods.length}
                    onChange={toggleSelectAll}
                  />
                </TableHead>
                <TableHead className="py-5">Preview</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Price</TableHead>
                <TableHead className="text-right pr-6">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {foods.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="h-80 text-center">
                    <div className="flex flex-col items-center justify-center text-muted-foreground">
                      <Utensils className="h-16 w-16 mb-4 opacity-10" />
                      <p className="font-semibold text-xl">Your menu is empty</p>
                      <p className="text-sm opacity-70">Add your first dish to showcase it to guests</p>
                      <Button asChild variant="outline" className="mt-6 rounded-xl border-dashed border-emerald-600/50 hover:bg-emerald-50">
                        <Link href="/restaurant-seller/foods/new">Add New Item</Link>
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ) : (
                foods.map((food) => (
                  <TableRow key={food.id} className={cn("hover:bg-muted/10 transition-all border-b-muted/10", selectedIds.has(food.id) && "bg-emerald-50/40 dark:bg-emerald-950/15")}>
                    <TableCell className="py-4 pl-6">
                      <Checkbox
                        checked={selectedIds.has(food.id)}
                        onChange={() => toggleSelectOne(food.id)}
                      />
                    </TableCell>
                    <TableCell className="py-4">
                      {(() => {
                        let imageUrl: string | null = null;
                        if (Array.isArray(food.images) && food.images.length > 0) {
                          imageUrl = food.images[0];
                        } else if (food.images && typeof food.images === 'string') {
                          try {
                            const parsed = JSON.parse(food.images);
                            if (Array.isArray(parsed) && parsed.length > 0) imageUrl = parsed[0];
                          } catch {}
                        }
                        return imageUrl ? (
                          <div className="relative w-16 h-16 rounded-xl overflow-hidden border border-muted/20 shadow-sm shrink-0">
                            <img src={imageUrl} alt={food.name} className="w-full h-full object-cover transform hover:scale-115 transition-transform duration-500" />
                          </div>
                        ) : (
                          <div className="w-16 h-16 rounded-xl bg-slate-100 flex items-center justify-center text-[10px] text-muted-foreground font-bold shrink-0">No Image</div>
                        );
                      })()}
                    </TableCell>
                    <TableCell>
                      <span className="font-bold text-base text-slate-800">{food.name}</span>
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary" className="rounded-lg font-bold px-3 py-1 bg-slate-50 border text-slate-600">
                        {food.category}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Badge className={`rounded-lg px-3 py-1 font-bold ${food.isVeg ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-rose-50 text-rose-700 border-rose-200"}`}>
                        {food.isVeg ? "Veg" : "Non-Veg"}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {food.discount && food.discount > 0 ? (
                        <div className="space-y-0.5">
                          <div className="font-black text-slate-900 text-base">
                            {formatCurrency(Math.max(0, food.price - food.discount))}
                          </div>
                          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <span className="line-through">{formatCurrency(food.price)}</span>
                            <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200/60 px-1.5 py-0.2 rounded-md">
                              Save {formatCurrency(food.discount)}
                            </span>
                          </div>
                        </div>
                      ) : (
                        <div className="font-black text-slate-900 text-base">
                          {formatCurrency(food.price)}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right pr-6">
                      <div className="flex justify-end gap-2">
                        <Button onClick={() => router.push(`/restaurant-seller/admanagement/new?foodId=${food.id}`)} variant="outline" size="sm" className="rounded-xl border-emerald-600/30 text-emerald-700 hover:bg-emerald-50">
                          <Megaphone className="h-4 w-4 mr-1.5 text-emerald-600" /> Promote
                        </Button>
                        <Button asChild variant="outline" size="sm" className="rounded-xl border-muted hover:bg-muted/50">
                          <Link href={`/restaurant-seller/foods/${food.id}/edit`}>
                            <Pencil className="h-4 w-4 mr-1.5" /> Edit
                          </Link>
                        </Button>
                        <TwoStepDeleteButton
                          endpoint={`/api/restaurant-seller/foods/${food.id}`}
                          ids={[food.id]}
                          entityLabel="Food Item"
                          entityLabelPlural="Food Items"
                          triggerClassName="rounded-xl shadow-lg shadow-destructive/10"
                          onSuccess={handleCompletedDelete}
                        />
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  )
}
