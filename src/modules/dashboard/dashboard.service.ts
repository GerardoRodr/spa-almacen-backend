import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { NON_STOCK_ITEM_TYPES } from '../../common/services/sequence-generator.service.js';
import { DashboardMetricsDto } from './dto/dashboard-metrics.dto.js';
import {
  DashboardTransferRouteDto,
  DashboardTransferSummaryDto,
} from './dto/dashboard-transfer-summary.dto.js';

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  private async resolveWarehouseTarget(warehouseId?: string) {
    const isSpecificWarehouse =
      warehouseId !== undefined &&
      warehouseId !== null &&
      warehouseId !== '' &&
      warehouseId !== 'ALL';

    if (!isSpecificWarehouse) {
      return {
        isSpecificWarehouse: false,
        warehouseId: 'ALL',
        warehouseName: 'Consolidado General (Todas las Sedes)',
        warehouseType: 'CONSOLIDATED',
      };
    }

    const warehouse = await this.prisma.warehouse.findUnique({
      where: { id: warehouseId },
      select: { id: true, name: true, type: true },
    });

    if (!warehouse) {
      throw new NotFoundException('Almacen no encontrado');
    }

    return {
      isSpecificWarehouse: true,
      warehouseId: warehouse.id,
      warehouseName: warehouse.name,
      warehouseType: warehouse.type,
    };
  }

  // Consulta metricas consolidadas o por sede para tarjetas de KPI
  async getMetrics(warehouseId?: string): Promise<DashboardMetricsDto> {
    const target = await this.resolveWarehouseTarget(warehouseId);
    const {
      isSpecificWarehouse,
      warehouseName: targetWarehouseName,
      warehouseType: targetWarehouseType,
    } = target;

    // Inversion y valorizacion calculada directamente en PostgreSQL
    let valuationRows: Array<{
      totalValuation: string | number;
      toolsValuation: string | number;
      totalActiveSkus: string | number;
    }>;

    if (isSpecificWarehouse) {
      valuationRows = await this.prisma.$queryRaw`
        SELECT 
          COALESCE(SUM(s."physicalQty" * s."averageCost"), 0)::numeric AS "totalValuation",
          COALESCE(SUM(CASE WHEN i."type" IN ('TOOL', 'EQUIPMENT', 'MACHINERY') THEN s."physicalQty" * s."averageCost" ELSE 0 END), 0)::numeric AS "toolsValuation",
          COUNT(DISTINCT s."itemId")::int AS "totalActiveSkus"
        FROM "Stock" s
        JOIN "Item" i ON s."itemId" = i."id"
        WHERE s."physicalQty" > 0 AND i."isActive" = true AND s."warehouseId" = ${warehouseId}
      `;
    } else {
      valuationRows = await this.prisma.$queryRaw`
        SELECT 
          COALESCE(SUM(s."physicalQty" * s."averageCost"), 0)::numeric AS "totalValuation",
          COALESCE(SUM(CASE WHEN i."type" IN ('TOOL', 'EQUIPMENT', 'MACHINERY') THEN s."physicalQty" * s."averageCost" ELSE 0 END), 0)::numeric AS "toolsValuation",
          COUNT(DISTINCT s."itemId")::int AS "totalActiveSkus"
        FROM "Stock" s
        JOIN "Item" i ON s."itemId" = i."id"
        WHERE s."physicalQty" > 0 AND i."isActive" = true
      `;
    }

    const valuation = valuationRows[0];
    const totalValuation = Number(valuation?.totalValuation ?? 0);
    const toolsValuation = Number(valuation?.toolsValuation ?? 0);
    const totalActiveSkus = Number(valuation?.totalActiveSkus ?? 0);

    // Conteo de insumos en nivel critico de existencias calculado en motor SQL
    let criticalItemsCount = 0;
    if (isSpecificWarehouse) {
      const critRows = await this.prisma.$queryRaw<
        Array<{ criticalCount: string | number }>
      >`
        SELECT COUNT(*)::int AS "criticalCount"
        FROM "Stock" s
        JOIN "Item" i ON s."itemId" = i."id"
        WHERE s."warehouseId" = ${warehouseId} AND i."isActive" = true AND i."type" NOT IN ('SERVICE', 'LABOR') AND i."minStockAlert" > 0 AND s."physicalQty" <= i."minStockAlert"
      `;
      criticalItemsCount = Number(critRows[0]?.criticalCount ?? 0);
    } else {
      const critRows = await this.prisma.$queryRaw<
        Array<{ criticalCount: string | number }>
      >`
        SELECT COUNT(*)::int AS "criticalCount"
        FROM (
          SELECT s."itemId"
          FROM "Stock" s
          JOIN "Item" i ON s."itemId" = i."id"
          WHERE i."isActive" = true AND i."type" NOT IN ('SERVICE', 'LABOR') AND i."minStockAlert" > 0
          GROUP BY s."itemId", i."minStockAlert"
          HAVING SUM(s."physicalQty") <= i."minStockAlert"
        ) sub
      `;
      criticalItemsCount = Number(critRows[0]?.criticalCount ?? 0);
    }

    // Cantidad de custodias pendientes de devolucion en campo y total de compras activas con IGV
    const custodyWhere: Record<string, unknown> = {
      returnDate: null,
      isReverted: false,
    };

    if (isSpecificWarehouse) {
      custodyWhere.warehouseId = warehouseId;
    }

    const [toolsInField, purchaseAggregate] = await Promise.all([
      this.prisma.toolCustody.count({
        where: custodyWhere,
      }),
      this.prisma.purchase.aggregate({
        where: {
          isReverted: false,
          ...(isSpecificWarehouse ? { warehouseId } : {}),
        },
        _sum: {
          totalAmountPEN: true,
        },
      }),
    ]);

    const suppliesValuation = Number(purchaseAggregate?._sum?.totalAmountPEN ?? 0);

    return {
      totalActiveSkus,
      inventoryValuationPEN: Number(totalValuation.toFixed(2)),
      suppliesValuationPEN: Number(suppliesValuation.toFixed(2)),
      toolsInvestmentPEN: Number(toolsValuation.toFixed(2)),
      toolsInField,
      criticalItemsCount,
      warehouseId: target.warehouseId,
      warehouseName: targetWarehouseName,
      warehouseType: targetWarehouseType,
    };
  }

  // Comparativa de volumen fisico entre Almacen Central y Almacenes de Obra (Top 8 en SQL nativo)
  async getStockComparison() {
    const rows = await this.prisma.$queryRaw<
      Array<{
        itemId: string;
        sku: string;
        name: string;
        baseUnit: string;
        centralQty: string | number;
        projectsQty: string | number;
      }>
    >`
      SELECT 
        i."id" AS "itemId",
        i."sku",
        i."name",
        i."baseUnit",
        COALESCE(SUM(CASE WHEN w."type" = 'CENTRAL' THEN s."physicalQty" ELSE 0 END), 0)::numeric AS "centralQty",
        COALESCE(SUM(CASE WHEN w."type" != 'CENTRAL' THEN s."physicalQty" ELSE 0 END), 0)::numeric AS "projectsQty"
      FROM "Item" i
      JOIN "Stock" s ON i."id" = s."itemId"
      JOIN "Warehouse" w ON s."warehouseId" = w."id"
      WHERE i."isActive" = true
      GROUP BY i."id", i."sku", i."name", i."baseUnit"
      HAVING SUM(s."physicalQty") > 0
      ORDER BY SUM(s."physicalQty") DESC
      LIMIT 8;
    `;

    return rows.map((r) => ({
      itemId: r.itemId,
      sku: r.sku,
      name: r.name,
      baseUnit: r.baseUnit,
      centralQty: Number(r.centralQty),
      projectsQty: Number(r.projectsQty),
    }));
  }

  // Lista de insumos con deficit o por debajo del umbral de reposicion urgente
  async getUrgentReplenishments(warehouseId?: string) {
    const isSpecificWarehouse =
      warehouseId !== undefined &&
      warehouseId !== null &&
      warehouseId !== '' &&
      warehouseId !== 'ALL';

    const stockWhere: Record<string, unknown> = {
      item: { isActive: true, type: { notIn: [...NON_STOCK_ITEM_TYPES] } },
    };
    if (isSpecificWarehouse) {
      stockWhere.warehouseId = warehouseId;
    }

    const stocks = await this.prisma.stock.findMany({
      where: stockWhere,
      include: {
        warehouse: { select: { id: true, name: true } },
        item: {
          select: {
            id: true,
            sku: true,
            name: true,
            baseUnit: true,
            type: true,
            minStockAlert: true,
          },
        },
      },
    });

    const urgentItems = [];

    for (const s of stocks) {
      const minAlert = Number(s.item.minStockAlert);
      const pQty = Number(s.physicalQty);

      if (minAlert > 0 && pQty <= minAlert) {
        urgentItems.push({
          stockId: s.id,
          warehouseId: s.warehouseId,
          warehouseName: s.warehouse.name,
          itemId: s.itemId,
          sku: s.item.sku,
          name: s.item.name,
          baseUnit: s.item.baseUnit,
          type: s.item.type,
          physicalQty: pQty,
          minStockAlert: minAlert,
          deficitQty: Math.max(0, minAlert - pQty),
        });
      }
    }

    return urgentItems;
  }

  // Lista de reservas logicas comprometidas para proyectos activos
  async getLogicalReservations() {
    const requirements = await this.prisma.projectRequirement.findMany({
      where: {
        allocatedQty: { gt: 0 },
        project: {
          status: { in: ['ACTIVE', 'PLANNING'] },
        },
      },
      include: {
        project: { select: { id: true, name: true } },
        item: {
          select: {
            id: true,
            sku: true,
            name: true,
            baseUnit: true,
          },
        },
      },
      orderBy: { allocatedQty: 'desc' },
    });

    return requirements.map((r) => ({
      projectId: r.projectId,
      projectName: r.project.name,
      itemId: r.itemId,
      sku: r.item.sku,
      name: r.item.name,
      baseUnit: r.item.baseUnit,
      allocatedQty: Number(r.allocatedQty),
      requiredQty: Number(r.requiredQty),
    }));
  }

  // Resumen monetario de transferencias entre almacenes agrupado por ruta origen -> destino
  async getTransferSummary(warehouseId?: string): Promise<DashboardTransferSummaryDto> {
    const target = await this.resolveWarehouseTarget(warehouseId);

    type RawTransferRouteRow = {
      originWarehouseId: string;
      originWarehouseName: string;
      originWarehouseType: string;
      destWarehouseId: string;
      destWarehouseName: string;
      destWarehouseType: string;
      transferCount: string | number;
      completedCount: string | number;
      inTransitCount: string | number;
      totalAmountPEN: string | number;
      completedAmountPEN: string | number;
      inTransitAmountPEN: string | number;
      discrepancyAmountPEN: string | number;
      lastDispatchedAt: Date | string | null;
    };

    const rawRows = target.isSpecificWarehouse
      ? await this.prisma.$queryRaw<RawTransferRouteRow[]>`
          SELECT
            t."originWarehouseId" AS "originWarehouseId",
            ow."name" AS "originWarehouseName",
            ow."type"::text AS "originWarehouseType",
            t."destWarehouseId" AS "destWarehouseId",
            dw."name" AS "destWarehouseName",
            dw."type"::text AS "destWarehouseType",
            COUNT(DISTINCT t."id")::int AS "transferCount",
            COUNT(DISTINCT CASE WHEN t."status" IN ('COMPLETED', 'DISCREPANCY') THEN t."id" END)::int AS "completedCount",
            COUNT(DISTINCT CASE WHEN t."status" IN ('PENDING', 'IN_TRANSIT') THEN t."id" END)::int AS "inTransitCount",
            COALESCE(SUM(ti."dispatchedQty" * ti."unitCostSnapshot"), 0)::numeric AS "totalAmountPEN",
            COALESCE(SUM(CASE WHEN t."status" IN ('COMPLETED', 'DISCREPANCY') THEN COALESCE(ti."receivedQty", ti."dispatchedQty") * ti."unitCostSnapshot" ELSE 0 END), 0)::numeric AS "completedAmountPEN",
            COALESCE(SUM(CASE WHEN t."status" IN ('PENDING', 'IN_TRANSIT') THEN ti."dispatchedQty" * ti."unitCostSnapshot" ELSE 0 END), 0)::numeric AS "inTransitAmountPEN",
            COALESCE(SUM(CASE WHEN t."status" = 'DISCREPANCY' THEN COALESCE(ti."discrepancyQty", 0) * ti."unitCostSnapshot" ELSE 0 END), 0)::numeric AS "discrepancyAmountPEN",
            MAX(COALESCE(t."dispatchedAt", t."createdAt")) AS "lastDispatchedAt"
          FROM "Transfer" t
          JOIN "Warehouse" ow ON t."originWarehouseId" = ow."id"
          JOIN "Warehouse" dw ON t."destWarehouseId" = dw."id"
          JOIN "TransferItem" ti ON ti."transferId" = t."id"
          WHERE t."status" != 'CANCELLED'
            AND (t."originWarehouseId" = ${target.warehouseId} OR t."destWarehouseId" = ${target.warehouseId})
          GROUP BY
            t."originWarehouseId", ow."name", ow."type",
            t."destWarehouseId", dw."name", dw."type"
          ORDER BY "totalAmountPEN" DESC, ow."name" ASC, dw."name" ASC
        `
      : await this.prisma.$queryRaw<RawTransferRouteRow[]>`
          SELECT
            t."originWarehouseId" AS "originWarehouseId",
            ow."name" AS "originWarehouseName",
            ow."type"::text AS "originWarehouseType",
            t."destWarehouseId" AS "destWarehouseId",
            dw."name" AS "destWarehouseName",
            dw."type"::text AS "destWarehouseType",
            COUNT(DISTINCT t."id")::int AS "transferCount",
            COUNT(DISTINCT CASE WHEN t."status" IN ('COMPLETED', 'DISCREPANCY') THEN t."id" END)::int AS "completedCount",
            COUNT(DISTINCT CASE WHEN t."status" IN ('PENDING', 'IN_TRANSIT') THEN t."id" END)::int AS "inTransitCount",
            COALESCE(SUM(ti."dispatchedQty" * ti."unitCostSnapshot"), 0)::numeric AS "totalAmountPEN",
            COALESCE(SUM(CASE WHEN t."status" IN ('COMPLETED', 'DISCREPANCY') THEN COALESCE(ti."receivedQty", ti."dispatchedQty") * ti."unitCostSnapshot" ELSE 0 END), 0)::numeric AS "completedAmountPEN",
            COALESCE(SUM(CASE WHEN t."status" IN ('PENDING', 'IN_TRANSIT') THEN ti."dispatchedQty" * ti."unitCostSnapshot" ELSE 0 END), 0)::numeric AS "inTransitAmountPEN",
            COALESCE(SUM(CASE WHEN t."status" = 'DISCREPANCY' THEN COALESCE(ti."discrepancyQty", 0) * ti."unitCostSnapshot" ELSE 0 END), 0)::numeric AS "discrepancyAmountPEN",
            MAX(COALESCE(t."dispatchedAt", t."createdAt")) AS "lastDispatchedAt"
          FROM "Transfer" t
          JOIN "Warehouse" ow ON t."originWarehouseId" = ow."id"
          JOIN "Warehouse" dw ON t."destWarehouseId" = dw."id"
          JOIN "TransferItem" ti ON ti."transferId" = t."id"
          WHERE t."status" != 'CANCELLED'
          GROUP BY
            t."originWarehouseId", ow."name", ow."type",
            t."destWarehouseId", dw."name", dw."type"
          ORDER BY "totalAmountPEN" DESC, ow."name" ASC, dw."name" ASC
        `;

    const roundMoney = (val: string | number | undefined): number =>
      Number((Number(val ?? 0)).toFixed(2));

    const routes: DashboardTransferRouteDto[] = rawRows.map((row) => ({
      originWarehouseId: row.originWarehouseId,
      originWarehouseName: row.originWarehouseName,
      originWarehouseType: row.originWarehouseType,
      destWarehouseId: row.destWarehouseId,
      destWarehouseName: row.destWarehouseName,
      destWarehouseType: row.destWarehouseType,
      transferCount: Number(row.transferCount ?? 0),
      completedCount: Number(row.completedCount ?? 0),
      inTransitCount: Number(row.inTransitCount ?? 0),
      totalAmountPEN: roundMoney(row.totalAmountPEN),
      completedAmountPEN: roundMoney(row.completedAmountPEN),
      inTransitAmountPEN: roundMoney(row.inTransitAmountPEN),
      discrepancyAmountPEN: roundMoney(row.discrepancyAmountPEN),
      lastDispatchedAt: row.lastDispatchedAt
        ? new Date(row.lastDispatchedAt).toISOString()
        : null,
    }));

    const totalTransfers = routes.reduce((acc, r) => acc + r.transferCount, 0);
    const completedTransfers = routes.reduce((acc, r) => acc + r.completedCount, 0);
    const inTransitTransfers = routes.reduce((acc, r) => acc + r.inTransitCount, 0);
    const totalAmountPEN = roundMoney(routes.reduce((acc, r) => acc + r.totalAmountPEN, 0));
    const completedAmountPEN = roundMoney(routes.reduce((acc, r) => acc + r.completedAmountPEN, 0));
    const inTransitAmountPEN = roundMoney(routes.reduce((acc, r) => acc + r.inTransitAmountPEN, 0));
    const discrepancyAmountPEN = roundMoney(
      routes.reduce((acc, r) => acc + r.discrepancyAmountPEN, 0),
    );

    const outgoingAmountPEN = target.isSpecificWarehouse
      ? roundMoney(
          routes
            .filter((r) => r.originWarehouseId === target.warehouseId)
            .reduce((acc, r) => acc + r.totalAmountPEN, 0),
        )
      : totalAmountPEN;

    const incomingAmountPEN = target.isSpecificWarehouse
      ? roundMoney(
          routes
            .filter((r) => r.destWarehouseId === target.warehouseId)
            .reduce((acc, r) => acc + r.totalAmountPEN, 0),
        )
      : totalAmountPEN;

    return {
      warehouseId: target.warehouseId,
      warehouseName: target.warehouseName,
      totalTransfers,
      completedTransfers,
      inTransitTransfers,
      totalAmountPEN,
      completedAmountPEN,
      inTransitAmountPEN,
      discrepancyAmountPEN,
      outgoingAmountPEN,
      incomingAmountPEN,
      routes,
    };
  }
}
