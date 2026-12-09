"use client"

import { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import { useSearchParams, useRouter } from "next/navigation"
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
import { cn, formatCurrency } from "@/lib/utils"
import { PageLoader } from "@/components/ui/page-loader"
import { Edit, Briefcase, Megaphone, CheckCircle2 } from "lucide-react"
import { AdminPagination } from "@/components/admin/admin-pagination"
import { getServiceDisplayImageUrls } from "@/lib/service-images"
import Checkbox from "@/ui/checkbox-v2"
import { TwoStepDeleteButton, DeleteResultAlert, type TwoStepDeleteResult } from "@/components/seller/two-step-delete-dialog"

type Service = {
  id: string
  name: string
  basePrice: number | null
  discount: number
  hasGst: boolean
  duration: number | null
  isActive: boolean
  images: unknown
  galleryImages?: unknown
  serviceCategory: { name: string }
  serviceType: string
  slots: unknown[]
  packages: unknown[]
  _count: { orderItems: number; reviews: number }
}

export function ServicesPageClient() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const page = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10) || 1)
  const perPage = Math.min(50, Math.max(1, parseInt(searchParams.get("perPage") ?? "10", 10) || 10))
  const [services, setServices] = useState<Service[]>([])
  const [loading, setLoading] = useState(true)
  const [totalCount, setTotalCount] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [deleteResult, setDeleteResult] = useState<TwoStepDeleteResult | null>(null)

  const loadServices = useCallback((silent = false) => {
    if (!silent) setLoading(true)
    return fetch(`/api/service-seller/services?page=${page}&perPage=${perPage}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (json?.services) {
          setServices(json.services)
          setTotalCount(json.totalCount ?? 0)
          setTotalPages(json.totalPages ?? 1)
        } else {
          setServices([])
          setTotalCount(0)
          setTotalPages(1)
        }
      })
      .catch(() => {
        setServices([])
        setTotalCount(0)
        setTotalPages(1)
      })
      .finally(() => setLoading(false))
  }, [page, perPage])

  useEffect(() => {
    loadServices()
    setSelectedIds(new Set())
  }, [loadServices])

  const paramsError = searchParams.get("error")
  const paramsSuccess = searchParams.get("success")
  const paginationParams = {
    error: paramsError ?? undefined,
    success: paramsSuccess ?? undefined,
  }

  const toggleSelectAll = () => {
    if (selectedIds.size === services.length && services.length > 0) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(services.map((s) => s.id)))
    }
  }

  const toggleSelectOne = (id: string) => {
    const next = new Set(selectedIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelectedIds(next)
  }

  async function handleCompletedDelete(res: TwoStepDeleteResult) {
    setDeleteResult(res)
    setSelectedIds(new Set())
    const wasLastOnPage = res.deletedCount >= services.length
    if (wasLastOnPage && page > 1) {
      router.replace(`/service-seller/services?page=${page - 1}`)
    } else {
      await loadServices(true)
      router.refresh()
    }
  }

  if (loading) return <PageLoader variant="listing" message="Loading services…" />

  return (
    <div className="container mx-auto py-8">
      <div className="flex justify-between items-center mb-6">
        <div>
          <h1 className="text-3xl font-bold">Services</h1>
          <p className="text-muted-foreground">Manage your service listings</p>
        </div>
        <Link href="/service-seller/services/new">
          <Button>Add Service</Button>
        </Link>
      </div>

      {paramsError && (
        <Alert variant="destructive" className="mb-6">
          <AlertDescription>{decodeURIComponent(paramsError)}</AlertDescription>
        </Alert>
      )}
      {paramsSuccess && (
        <Alert className="mb-6 border-green-500/40 bg-green-50 text-green-800 dark:bg-green-950/30 dark:text-green-400">
          <AlertDescription className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-400 shrink-0" />
            <span>
              {paramsSuccess === "created"
                ? "Service created successfully!"
                : decodeURIComponent(paramsSuccess)}
            </span>
          </AlertDescription>
        </Alert>
      )}

      <DeleteResultAlert result={deleteResult} onDismiss={() => setDeleteResult(null)} />

      {selectedIds.size > 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 px-6 py-4 bg-primary/5 border border-primary/20 rounded-2xl">
          <div className="flex items-center gap-3">
            <Badge className="rounded-full px-3 bg-primary text-primary-foreground">
              {selectedIds.size} Selected
            </Badge>
            <p className="text-sm font-medium text-muted-foreground">
              services ready (services with customer bookings are automatically skipped)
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
              endpoint="/api/service-seller/services"
              ids={Array.from(selectedIds)}
              entityLabel="Service"
              entityLabelPlural="Services"
              extraNote="Any service with existing customer orders/bookings will be skipped automatically."
              triggerText={`Delete Selected (${selectedIds.size})`}
              triggerClassName="rounded-xl"
              onSuccess={handleCompletedDelete}
            />
          </div>
        </div>
      )}

      {services.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center">
            <p className="text-muted-foreground mb-4">No services yet</p>
            <Link href="/service-seller/services/new">
              <Button>Create Your First Service</Button>
            </Link>
          </CardContent>
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[46px]">
                    <Checkbox
                      checked={services.length > 0 && selectedIds.size === services.length}
                      onChange={toggleSelectAll}
                    />
                  </TableHead>
                  <TableHead className="w-16 shrink-0">Image</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead className="hidden sm:table-cell">Category</TableHead>
                  <TableHead className="hidden md:table-cell">Type</TableHead>
                  <TableHead>Price</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden lg:table-cell text-right">Bookings / Reviews</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {services.map((service) => {
                  const imageUrls = getServiceDisplayImageUrls({
                    images: service.images,
                    galleryImages: service.galleryImages,
                  })
                  const firstImage = imageUrls[0]
                  const priceText = service.basePrice != null
                    ? formatCurrency(Math.max(0, service.basePrice - service.discount))
                    : "On request"
                  return (
                    <TableRow key={service.id} className={cn(selectedIds.has(service.id) && "bg-primary/5")}>
                      <TableCell>
                        <Checkbox
                          checked={selectedIds.has(service.id)}
                          onChange={() => toggleSelectOne(service.id)}
                        />
                      </TableCell>
                      <TableCell>
                        <Link href={`/service-seller/services/${service.id}`} className="block w-12 h-12 rounded overflow-hidden bg-muted shrink-0">
                          {firstImage ? (
                            <img src={firstImage} alt={service.name} className="h-12 w-12 object-cover" referrerPolicy="no-referrer" />
                          ) : (
                            <div className="h-12 w-12 flex items-center justify-center text-muted-foreground">
                              <Briefcase className="h-6 w-6" />
                            </div>
                          )}
                        </Link>
                      </TableCell>
                      <TableCell>
                        <Link href={`/service-seller/services/${service.id}`} className="font-medium hover:underline line-clamp-2">
                          {service.name}
                        </Link>
                        <p className="text-xs text-muted-foreground sm:hidden mt-0.5">{service.serviceCategory.name}</p>
                      </TableCell>
                      <TableCell className="hidden sm:table-cell text-muted-foreground">{service.serviceCategory.name}</TableCell>
                      <TableCell className="hidden md:table-cell text-muted-foreground text-sm">{service.serviceType.replace("_", " ")}</TableCell>
                      <TableCell className="font-medium whitespace-nowrap">{priceText}</TableCell>
                      <TableCell>
                        <Badge variant={service.isActive ? "default" : "secondary"}>{service.isActive ? "Active" : "Inactive"}</Badge>
                      </TableCell>
                      <TableCell className="hidden lg:table-cell text-right text-sm text-muted-foreground">
                        {service._count.orderItems} / {service._count.reviews}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-2 flex-wrap">
                          <Button variant="default" size="sm" className="bg-blue-600 hover:bg-blue-700" asChild>
                            <Link href={`/service-seller/admanagement/new?serviceId=${service.id}`}>
                              <Megaphone className="mr-2 h-4 w-4 shrink-0" />
                              Promote
                            </Link>
                          </Button>
                          <Button variant="outline" size="sm" asChild>
                            <Link href={`/service-seller/services/${service.id}`}>
                              <Edit className="mr-2 h-4 w-4 shrink-0" />
                              Edit
                            </Link>
                          </Button>
                          <TwoStepDeleteButton
                            endpoint={`/api/service-seller/services/${service.id}`}
                            ids={[service.id]}
                            entityLabel="Service"
                            entityLabelPlural="Services"
                            onSuccess={handleCompletedDelete}
                          />
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
          <div className="px-6 pb-6">
            <AdminPagination
              basePath="/service-seller/services"
              currentPage={page}
              totalPages={totalPages}
              totalCount={totalCount}
              pageSize={perPage}
              params={paginationParams}
            />
          </div>
        </Card>
      )}
    </div>
  )
}
