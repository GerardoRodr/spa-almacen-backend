import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import {
  ItemType,
  MeterType,
  MovementType,
  Prisma,
  ProjectStatus,
  Role,
  TransferStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  SequenceGeneratorService,
  isNonStockItemType,
} from '../../common/services/sequence-generator.service.js';
import { CreateItemDto } from './dto/create-item.dto.js';
import { UpdateItemDto } from './dto/update-item.dto.js';
import { ItemFilterDto } from './dto/item-filter.dto.js';
import { CreateItemAliasDto } from './dto/create-item-alias.dto.js';
import { UpdateItemAliasDto } from './dto/update-item-alias.dto.js';
import { ItemAliasFilterDto } from './dto/item-alias-filter.dto.js';
import { CreateItemCategoryDto } from './dto/create-item-category.dto.js';
import { UpdateItemCategoryDto } from './dto/update-item-category.dto.js';

export interface ItemActiveUsage {
  totalPhysicalQty: number;
  totalReservedQty: number;
  totalLoanedQty: number;
  openCustodiesCount: number;
  inTransitTransfersCount: number;
  openMachineryShiftsCount: number;
  activeProjectRequirementsCount: number;
  aliasesCount: number;
}

export interface ItemHistoryUsage {
  purchaseDetailsCount: number;
  movementItemsCount: number;
  transferItemsCount: number;
  projectRequirementsCount: number;
  toolCustodiesCount: number;
  machineryShiftLogsCount: number;
}

export interface ItemUsageSummary {
  activeUsage: ItemActiveUsage;
  historyUsage: ItemHistoryUsage;
  hasActiveUsage: boolean;
  hasHistory: boolean;
  canDelete: boolean;
  canDeactivate: boolean;
  activeUsageReasons: string[];
}

@Injectable()
export class ItemsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequenceGenerator: SequenceGeneratorService,
  ) {}

  // Previsualizar proximo SKU sugerido segun clasificacion
  async previewNextSku(type: ItemType) {
    return this.sequenceGenerator.previewNextItemSku(this.prisma, type);
  }

  // Listar catalogo de items con paginacion y filtros
  async findAll(filter: ItemFilterDto) {
    const page = Number(filter.page) || 1;
    const limit = Number(filter.limit) || 20;
    const skip = (page - 1) * limit;

    const where: Record<string, unknown> = {};

    if (!filter.includeInactive) {
      where.isActive = true;
    }

    if (filter.search && filter.search.trim()) {
      const term = filter.search.trim();
      where.OR = [
        { sku: { contains: term, mode: 'insensitive' } },
        { name: { contains: term, mode: 'insensitive' } },
        { description: { contains: term, mode: 'insensitive' } },
      ];
    }

    if (filter.type) {
      where.type = filter.type;
    }

    if (filter.categoryId) {
      where.categoryId = filter.categoryId;
    }

    if (filter.baseUnit && filter.baseUnit.trim()) {
      where.baseUnit = {
        contains: filter.baseUnit.trim(),
        mode: 'insensitive',
      };
    }

    if (filter.isPerishable !== undefined) {
      where.isPerishable = filter.isPerishable;
    }

    if (filter.lowStockOnly) {
      const critRows = filter.warehouseId
        ? await this.prisma.$queryRaw<Array<{ itemId: string }>>`
            SELECT s."itemId"
            FROM "Stock" s
            JOIN "Item" i ON s."itemId" = i."id"
            WHERE s."warehouseId" = ${filter.warehouseId}
              AND i."isActive" = true
              AND i."type" NOT IN ('SERVICE', 'LABOR')
              AND i."minStockAlert" > 0
              AND s."physicalQty" <= i."minStockAlert"
          `
        : await this.prisma.$queryRaw<Array<{ itemId: string }>>`
            SELECT s."itemId"
            FROM "Stock" s
            JOIN "Item" i ON s."itemId" = i."id"
            WHERE i."isActive" = true
              AND i."type" NOT IN ('SERVICE', 'LABOR')
              AND i."minStockAlert" > 0
            GROUP BY s."itemId", i."minStockAlert"
            HAVING SUM(s."physicalQty") <= i."minStockAlert"
          `;
      where.id = { in: critRows.map((r) => r.itemId) };
    }

    if (filter.inStockOnly) {
      where.stocks = {
        some: {
          physicalQty: { gt: 0 },
          ...(filter.warehouseId ? { warehouseId: filter.warehouseId } : {}),
        },
      };
    }

    const [total, data] = await Promise.all([
      this.prisma.item.count({ where }),
      this.prisma.item.findMany({
        where,
        skip,
        take: limit,
        orderBy: { name: 'asc' },
        include: {
          category: {
            select: {
              id: true,
              name: true,
              code: true,
              isActive: true,
            },
          },
          stocks: {
            include: {
              warehouse: {
                select: {
                  id: true,
                  name: true,
                  type: true,
                  isTemporary: true,
                  isActive: true,
                },
              },
            },
          },
          _count: {
            select: { stocks: true, aliases: true },
          },
        },
      }),
    ]);

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // Registrar nuevo insumo o herramienta en el catalogo maestro
  async create(
    dto: CreateItemDto,
    user?: { id: string; role: Role; assignedWarehouses?: Array<{ warehouseId: string }> },
  ) {
    return this.prisma.$transaction(async (tx) => {
      let formattedSku: string;
      if (dto.sku && dto.sku.trim()) {
        formattedSku = dto.sku.trim().toUpperCase();
        const existing = await tx.item.findUnique({
          where: { sku: formattedSku },
        });
        if (existing) {
          throw new ConflictException(
            `Ya existe un item registrado con el SKU: ${formattedSku}`,
          );
        }
      } else {
        formattedSku = await this.sequenceGenerator.getNextItemSku(tx, dto.type);
      }

      const formattedBaseUnit = dto.baseUnit.trim().toUpperCase();

      if (dto.categoryId) {
        const category = await tx.itemCategory.findUnique({
          where: { id: dto.categoryId },
        });
        if (!category) {
          throw new NotFoundException('La clasificacion especificada no existe');
        }
      }

      // Asegurar que la unidad de medida exista en el catalogo maestro y este activa
      const unitInMaster = await tx.measurementUnit.findUnique({
        where: { code: formattedBaseUnit },
      });
      if (unitInMaster && !unitInMaster.isActive) {
        throw new BadRequestException(
          `La unidad de medida ${formattedBaseUnit} se encuentra inactiva en el catalogo maestro`,
        );
      }
      if (!unitInMaster) {
        await tx.measurementUnit.create({
          data: {
            code: formattedBaseUnit,
            name: formattedBaseUnit,
            description: 'Unidad registrada dinamicamente desde catalogo de items',
            isActive: true,
          },
        });
      }

      const resolvedMeterType =
        dto.type === ItemType.MACHINERY
          ? (dto.meterType ?? MeterType.HOUR_METER)
          : null;

      const isNonStock = isNonStockItemType(dto.type);
      if (isNonStock && dto.initialStock && dto.initialStock.quantity > 0) {
        throw new BadRequestException(
          'Los insumos de tipo SERVICIO o MANO DE OBRA no generan existencias fisicas en almacen',
        );
      }

      const createdItem = await tx.item.create({
        data: {
          sku: formattedSku,
          name: dto.name.trim(),
          description: dto.description?.trim() || null,
          baseUnit: formattedBaseUnit,
          type: dto.type,
          meterType: resolvedMeterType,
          minStockAlert: isNonStock ? 0 : (dto.minStockAlert ?? 0),
          isPerishable: isNonStock ? false : (dto.isPerishable ?? false),
          trackLot: isNonStock ? false : (dto.trackLot ?? false),
          trackExpiration: isNonStock ? false : (dto.trackExpiration ?? false),
          categoryId: dto.categoryId ?? null,
        },
        include: {
          category: true,
        },
      });

      let initialMovementId: string | undefined = undefined;

      // Procesar registro atomico de stock fisico inicial si se envia
      if (dto.initialStock && dto.initialStock.quantity > 0) {
        const initWhId = dto.initialStock.warehouseId;
        const warehouse = await tx.warehouse.findUnique({
          where: { id: initWhId },
        });

        if (!warehouse) {
          throw new NotFoundException('Almacen de destino no encontrado para stock inicial');
        }
        if (!warehouse.isActive) {
          throw new BadRequestException('El almacen de destino se encuentra inactivo');
        }

        // Si el usuario es WAREHOUSE_KEEPER, validar que tenga asignado el almacen
        if (user && user.role === Role.WAREHOUSE_KEEPER) {
          const userWarehouses = await tx.userWarehouse.findMany({
            where: { userId: user.id },
            select: { warehouseId: true },
          });
          const hasAccess = userWarehouses.some((w) => w.warehouseId === initWhId);
          if (!hasAccess) {
            throw new BadRequestException('No tiene permisos para ingresar stock en el almacen seleccionado');
          }
        }

        // Determinar costo unitario efectivo: 0 para almaceneros o si se omite; costo real si es ADMIN
        const isKeeper = user && user.role === Role.WAREHOUSE_KEEPER;
        const initialUnitCost = isKeeper ? 0 : Number(dto.initialStock.unitCost ?? 0);
        const initQty = Number(dto.initialStock.quantity);

        await tx.stock.create({
          data: {
            warehouseId: initWhId,
            itemId: createdItem.id,
            physicalQty: initQty,
            averageCost: initialUnitCost,
          },
        });

        const movementNumber = await this.sequenceGenerator.getNextCode(tx, 'MOV');
        const fallbackUserId = user?.id || (await tx.user.findFirst({ select: { id: true } }))!.id;
        const movement = await tx.movement.create({
          data: {
            movementNumber,
            type: MovementType.INVENTORY_ADJUSTMENT,
            originWarehouseId: initWhId,
            userId: fallbackUserId,
            observation: dto.initialStock.observation?.trim()
              ? `[STOCK INICIAL] ${dto.initialStock.observation.trim()}`
              : `[STOCK INICIAL] Alta de inventario fisico en ${warehouse.name}`,
            items: {
              create: [
                {
                  itemId: createdItem.id,
                  quantity: initQty,
                  unitCostSnapshot: initialUnitCost,
                  totalCostSnapshot: Number((initQty * initialUnitCost).toFixed(2)),
                },
              ],
            },
          },
        });

        initialMovementId = movement.id;
      }

      // Devolver item con stocks incluidos
      const fullItem =
        (await tx.item.findUnique({
          where: { id: createdItem.id },
          include: {
            category: true,
            stocks: {
              include: {
                warehouse: {
                  select: {
                    id: true,
                    name: true,
                    type: true,
                    isActive: true,
                  },
                },
              },
            },
          },
        })) || createdItem;

      return {
        ...fullItem,
        initialMovementId,
      };
    });
  }

  // Evaluar uso vigente e historial operativo/contable del insumo
  private async evaluateItemUsage(
    id: string,
    db: PrismaService | Prisma.TransactionClient,
    stocks: Array<{
      physicalQty?: unknown;
      reservedQty?: unknown;
      loanedQty?: unknown;
    }> = [],
  ): Promise<ItemUsageSummary> {
    const totalPhysicalQty = stocks.reduce(
      (acc, s) => acc + Number(s.physicalQty ?? 0),
      0,
    );
    const totalReservedQty = stocks.reduce(
      (acc, s) => acc + Number(s.reservedQty ?? 0),
      0,
    );
    const totalLoanedQty = stocks.reduce(
      (acc, s) => acc + Number(s.loanedQty ?? 0),
      0,
    );

    const [
      openCustodiesRaw,
      inTransitTransfersRaw,
      openMachineryShiftsRaw,
      activeProjectRequirementsRaw,
      aliasesRaw,
      purchaseDetailsRaw,
      movementItemsRaw,
      transferItemsRaw,
      projectRequirementsRaw,
      toolCustodiesRaw,
      machineryShiftLogsRaw,
    ] = await Promise.all([
      db.toolCustody?.count
        ? db.toolCustody.count({
            where: { itemId: id, returnDate: null, isReverted: false },
          })
        : Promise.resolve(0),
      db.transferItem?.count
        ? db.transferItem.count({
            where: {
              itemId: id,
              transfer: {
                status: { in: [TransferStatus.PENDING, TransferStatus.IN_TRANSIT] },
              },
            },
          })
        : Promise.resolve(0),
      db.machineryShiftLog?.count
        ? db.machineryShiftLog.count({
            where: { itemId: id, endDateTime: null, isReverted: false },
          })
        : Promise.resolve(0),
      db.projectRequirement?.count
        ? db.projectRequirement.count({
            where: {
              itemId: id,
              project: {
                status: { in: [ProjectStatus.PLANNING, ProjectStatus.ACTIVE] },
              },
            },
          })
        : Promise.resolve(0),
      db.itemAlias?.count
        ? db.itemAlias.count({ where: { itemId: id } })
        : Promise.resolve(0),
      db.purchaseDetail?.count
        ? db.purchaseDetail.count({ where: { itemId: id } })
        : Promise.resolve(0),
      db.movementItem?.count
        ? db.movementItem.count({ where: { itemId: id } })
        : Promise.resolve(0),
      db.transferItem?.count
        ? db.transferItem.count({ where: { itemId: id } })
        : Promise.resolve(0),
      db.projectRequirement?.count
        ? db.projectRequirement.count({ where: { itemId: id } })
        : Promise.resolve(0),
      db.toolCustody?.count
        ? db.toolCustody.count({ where: { itemId: id } })
        : Promise.resolve(0),
      db.machineryShiftLog?.count
        ? db.machineryShiftLog.count({ where: { itemId: id } })
        : Promise.resolve(0),
    ]);

    const openCustodiesCount = Number(openCustodiesRaw ?? 0);
    const inTransitTransfersCount = Number(inTransitTransfersRaw ?? 0);
    const openMachineryShiftsCount = Number(openMachineryShiftsRaw ?? 0);
    const activeProjectRequirementsCount = Number(activeProjectRequirementsRaw ?? 0);
    const aliasesCount = Number(aliasesRaw ?? 0);

    const purchaseDetailsCount = Number(purchaseDetailsRaw ?? 0);
    const movementItemsCount = Number(movementItemsRaw ?? 0);
    const transferItemsCount = Number(transferItemsRaw ?? 0);
    const projectRequirementsCount = Number(projectRequirementsRaw ?? 0);
    const toolCustodiesCount = Number(toolCustodiesRaw ?? 0);
    const machineryShiftLogsCount = Number(machineryShiftLogsRaw ?? 0);

    const activeUsageReasons: string[] = [];
    if (totalPhysicalQty > 0) {
      activeUsageReasons.push(`stock fisico (${totalPhysicalQty})`);
    }
    if (totalReservedQty > 0) {
      activeUsageReasons.push(`stock reservado (${totalReservedQty})`);
    }
    if (totalLoanedQty > 0) {
      activeUsageReasons.push(`stock prestado (${totalLoanedQty})`);
    }
    if (openCustodiesCount > 0) {
      activeUsageReasons.push(`prestamos en custodia activos (${openCustodiesCount})`);
    }
    if (inTransitTransfersCount > 0) {
      activeUsageReasons.push(
        `transferencias pendientes o en transito (${inTransitTransfersCount})`,
      );
    }
    if (openMachineryShiftsCount > 0) {
      activeUsageReasons.push(
        `jornadas de maquinaria abiertas (${openMachineryShiftsCount})`,
      );
    }
    if (activeProjectRequirementsCount > 0) {
      activeUsageReasons.push(
        `requerimientos en proyectos activos o en planificacion (${activeProjectRequirementsCount})`,
      );
    }
    if (aliasesCount > 0) {
      activeUsageReasons.push(`equivalencias S10 vinculadas (${aliasesCount})`);
    }

    const hasActiveUsage = activeUsageReasons.length > 0;
    const hasHistory =
      purchaseDetailsCount +
        movementItemsCount +
        transferItemsCount +
        projectRequirementsCount +
        toolCustodiesCount +
        machineryShiftLogsCount >
      0;

    return {
      activeUsage: {
        totalPhysicalQty,
        totalReservedQty,
        totalLoanedQty,
        openCustodiesCount,
        inTransitTransfersCount,
        openMachineryShiftsCount,
        activeProjectRequirementsCount,
        aliasesCount,
      },
      historyUsage: {
        purchaseDetailsCount,
        movementItemsCount,
        transferItemsCount,
        projectRequirementsCount,
        toolCustodiesCount,
        machineryShiftLogsCount,
      },
      hasActiveUsage,
      hasHistory,
      canDelete: !hasActiveUsage && !hasHistory,
      canDeactivate: !hasActiveUsage,
      activeUsageReasons,
    };
  }

  // Obtener detalle del item con consolidado de stock corporativo y alias S10
  async findOne(id: string) {
    const item = await this.prisma.item.findUnique({
      where: { id },
      include: {
        category: true,
        aliases: {
          orderBy: { s10RawName: 'asc' },
        },
        stocks: {
          include: {
            warehouse: {
              select: {
                id: true,
                name: true,
                type: true,
                isActive: true,
              },
            },
          },
          orderBy: { warehouse: { name: 'asc' } },
        },
      },
    });

    if (!item) {
      throw new NotFoundException('Item no encontrado en el catalogo maestro');
    }

    const stocks = item.stocks ?? [];

    // Calcular metricas de uso vigente, historial y transacciones para control de doble confirmacion
    const [stocksWithQtyCountRaw, usageSummary] = await Promise.all([
      this.prisma.stock.count({
        where: { itemId: id, physicalQty: { gt: 0 } },
      }),
      this.evaluateItemUsage(id, this.prisma, stocks),
    ]);

    const stocksWithQtyCount = Number(stocksWithQtyCountRaw ?? 0);
    const {
      movementItemsCount,
      purchaseDetailsCount,
      transferItemsCount,
    } = usageSummary.historyUsage;

    const hasTransactions =
      stocksWithQtyCount > 0 ||
      movementItemsCount > 0 ||
      purchaseDetailsCount > 0 ||
      transferItemsCount > 0;

    return {
      ...item,
      totals: {
        totalPhysicalQty: usageSummary.activeUsage.totalPhysicalQty,
        totalReservedQty: usageSummary.activeUsage.totalReservedQty,
        totalLoanedQty: usageSummary.activeUsage.totalLoanedQty,
        netAvailableCentralQty: stocks
          .filter((s) => s.warehouse?.type === 'CENTRAL')
          .reduce(
            (acc, s) => acc + (Number(s.physicalQty) - Number(s.reservedQty)),
            0,
          ),
      },
      hasTransactions,
      transactionStats: {
        stocksWithQtyCount,
        movementItemsCount,
        purchaseDetailsCount,
        transferItemsCount,
      },
      usageSummary,
    };
  }

  // Actualizar datos maestros del item
  async update(id: string, dto: UpdateItemDto) {
    const currentItem = await this.findOne(id);

    if (
      dto.isActive === false &&
      currentItem.isActive !== false &&
      currentItem.usageSummary.hasActiveUsage
    ) {
      throw new BadRequestException(
        `No se puede desactivar el insumo "${currentItem.name}" porque mantiene uso vigente: ${currentItem.usageSummary.activeUsageReasons.join(', ')}.`,
      );
    }

    if (dto.categoryId) {
      const category = await this.prisma.itemCategory.findUnique({
        where: { id: dto.categoryId },
      });
      if (!category) {
        throw new NotFoundException('La clasificacion especificada no existe');
      }
    }

    // Validacion y guarda para alteracion de baseUnit
    let formattedBaseUnit: string | undefined = undefined;
    if (dto.baseUnit) {
      formattedBaseUnit = dto.baseUnit.trim().toUpperCase();

      if (formattedBaseUnit !== currentItem.baseUnit) {
        // Verificar estado en catalogo maestro de unidades
        const unitInMaster = await this.prisma.measurementUnit.findUnique({
          where: { code: formattedBaseUnit },
        });

        if (unitInMaster && !unitInMaster.isActive) {
          throw new BadRequestException(
            `La unidad de medida ${formattedBaseUnit} se encuentra inactiva en el catalogo maestro`,
          );
        }

        if (!unitInMaster) {
          await this.prisma.measurementUnit.create({
            data: {
              code: formattedBaseUnit,
              name: formattedBaseUnit,
              description: 'Unidad registrada dinamicamente desde actualizacion de item',
              isActive: true,
            },
          });
        }

        // Si tiene movimientos o existencias activas, exigir confirmacion explicita
        if (currentItem.hasTransactions && !dto.confirmUnitChange) {
          throw new BadRequestException({
            statusCode: 400,
            code: 'REQUIRES_DOUBLE_CONFIRMATION',
            message:
              'El insumo cuenta con existencias fisicas o movimientos historicos registrados. Modificar su unidad base requiere doble confirmacion explicita.',
            details: currentItem.transactionStats,
          });
        }
      }
    }

    const effectiveType = dto.type ?? currentItem.type;
    const isNonStock = isNonStockItemType(effectiveType);
    let resolvedMeterType: MeterType | null | undefined = undefined;
    if (effectiveType !== ItemType.MACHINERY) {
      resolvedMeterType = null;
    } else if (dto.meterType !== undefined) {
      resolvedMeterType = dto.meterType ?? MeterType.HOUR_METER;
    } else if (!currentItem.meterType) {
      resolvedMeterType = MeterType.HOUR_METER;
    }

    return this.prisma.item.update({
      where: { id },
      data: {
        name: dto.name ? dto.name.trim() : undefined,
        description:
          dto.description !== undefined ? dto.description?.trim() || null : undefined,
        baseUnit: formattedBaseUnit,
        type: dto.type,
        meterType: resolvedMeterType,
        minStockAlert: isNonStock ? 0 : dto.minStockAlert,
        isPerishable: isNonStock ? false : dto.isPerishable,
        trackLot: isNonStock ? false : dto.trackLot,
        trackExpiration: isNonStock ? false : dto.trackExpiration,
        categoryId: dto.categoryId !== undefined ? dto.categoryId : undefined,
        isActive: dto.isActive,
      },
      include: {
        category: true,
      },
    });
  }

  // Eliminar fisicamente o desactivar logicamente un item del catalogo (ADMIN y MODERATOR)
  async remove(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.item.findUnique({
        where: { id },
        include: {
          stocks: {
            select: {
              physicalQty: true,
              reservedQty: true,
              loanedQty: true,
            },
          },
        },
      });

      if (!item) {
        throw new NotFoundException('Item no encontrado en el catalogo maestro');
      }

      const usage = await this.evaluateItemUsage(id, tx, item.stocks);

      if (usage.hasActiveUsage) {
        throw new BadRequestException(
          `No se puede eliminar el insumo "${item.name}" porque mantiene uso vigente: ${usage.activeUsageReasons.join(', ')}.`,
        );
      }

      if (!usage.hasHistory) {
        await tx.item.delete({
          where: { id },
        });

        return {
          action: 'DELETED',
          message: 'Insumo eliminado permanentemente del catalogo maestro.',
        };
      }

      if (item.isActive === false) {
        throw new BadRequestException(
          `El insumo "${item.name}" ya se encuentra desactivado y conserva historial operativo, por lo que no puede eliminarse fisicamente.`,
        );
      }

      await tx.item.update({
        where: { id },
        data: { isActive: false },
      });

      return {
        action: 'DEACTIVATED',
        message:
          'El insumo posee historial cerrado. Se ha desactivado logicamente para preservar la integridad del Kardex.',
      };
    });
  }

  // Calcular resumen global de alias y lista de insumos con multiples alias
  private async getAliasesSummaryAndMultipleIds() {
    const grouped =
      (await this.prisma.itemAlias.groupBy({
        by: ['itemId'],
        _count: { _all: true },
      })) ?? [];

    const totalAliases = grouped.reduce((acc, g) => acc + g._count._all, 0);
    const totalItemsWithAliases = grouped.length;
    const multipleAliasItemIds = grouped
      .filter((g) => g._count._all > 1)
      .map((g) => g.itemId);
    const itemsWithMultipleAliases = multipleAliasItemIds.length;

    return {
      summary: {
        totalAliases,
        totalItemsWithAliases,
        itemsWithMultipleAliases,
      },
      multipleAliasItemIds,
    };
  }

  // Resolver filtro de itemId considerando bandera onlyMultiple y cortocircuito vacio
  private resolveAliasItemIdFilter(
    onlyMultiple: boolean | undefined,
    itemId: string | undefined,
    multipleAliasItemIds: string[],
  ): { empty: true } | { empty: false; filter?: string | { in: string[] } } {
    if (onlyMultiple) {
      if (itemId) {
        if (!multipleAliasItemIds.includes(itemId)) {
          return { empty: true };
        }
        return { empty: false, filter: itemId };
      }

      if (multipleAliasItemIds.length === 0) {
        return { empty: true };
      }
      return { empty: false, filter: { in: multipleAliasItemIds } };
    }

    if (itemId) {
      return { empty: false, filter: itemId };
    }

    return { empty: false };
  }

  // Listar insumos maestros agrupados con sus alias S10 (1:N) paginados
  async findGroupedAliases(filter: ItemAliasFilterDto) {
    const page = Math.max(1, Number(filter.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(filter.limit) || 20));
    const skip = (page - 1) * limit;

    const { summary, multipleAliasItemIds } =
      await this.getAliasesSummaryAndMultipleIds();

    const resolvedIdFilter = this.resolveAliasItemIdFilter(
      filter.onlyMultiple,
      filter.itemId,
      multipleAliasItemIds,
    );

    if (resolvedIdFilter.empty) {
      return {
        data: [],
        meta: {
          total: 0,
          page,
          limit,
          totalPages: 1,
        },
        summary,
      };
    }

    const where: Prisma.ItemWhereInput = {
      aliases: { some: {} },
    };

    if (resolvedIdFilter.filter !== undefined) {
      where.id = resolvedIdFilter.filter;
    }

    if (filter.search?.trim()) {
      const term = filter.search.trim();
      where.OR = [
        { sku: { contains: term, mode: 'insensitive' } },
        { name: { contains: term, mode: 'insensitive' } },
        {
          aliases: {
            some: {
              OR: [
                { s10RawName: { contains: term, mode: 'insensitive' } },
                { s10Code: { contains: term, mode: 'insensitive' } },
                { s10Unit: { contains: term, mode: 'insensitive' } },
              ],
            },
          },
        },
      ];
    }

    const [total, items] = await Promise.all([
      this.prisma.item.count({ where }),
      this.prisma.item.findMany({
        where,
        skip,
        take: limit,
        orderBy: { name: 'asc' },
        select: {
          id: true,
          sku: true,
          name: true,
          baseUnit: true,
          type: true,
          isActive: true,
          aliases: {
            orderBy: { s10RawName: 'asc' },
            select: {
              id: true,
              itemId: true,
              s10RawName: true,
              s10Code: true,
              s10Unit: true,
              conversionFactor: true,
            },
          },
          _count: {
            select: { aliases: true },
          },
        },
      }),
    ]);

    const data = items.map((item) => ({
      id: item.id,
      sku: item.sku,
      name: item.name,
      baseUnit: item.baseUnit,
      type: item.type,
      isActive: item.isActive,
      aliasCount: item._count?.aliases ?? item.aliases.length,
      aliases: item.aliases,
    }));

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
      summary,
    };
  }

  // Listar equivalencias de alias S10 paginadas con buscador
  async findAllAliases(filter: ItemAliasFilterDto) {
    const page = Math.max(1, Number(filter.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(filter.limit) || 20));
    const skip = (page - 1) * limit;

    const { summary, multipleAliasItemIds } =
      await this.getAliasesSummaryAndMultipleIds();

    const resolvedIdFilter = this.resolveAliasItemIdFilter(
      filter.onlyMultiple,
      filter.itemId,
      multipleAliasItemIds,
    );

    if (resolvedIdFilter.empty) {
      return {
        data: [],
        meta: {
          total: 0,
          page,
          limit,
          totalPages: 1,
        },
        summary,
      };
    }

    const where: Prisma.ItemAliasWhereInput = {};

    if (resolvedIdFilter.filter !== undefined) {
      where.itemId = resolvedIdFilter.filter;
    }

    if (filter.search && filter.search.trim()) {
      const term = filter.search.trim();
      where.OR = [
        { s10RawName: { contains: term, mode: 'insensitive' } },
        { s10Code: { contains: term, mode: 'insensitive' } },
        { s10Unit: { contains: term, mode: 'insensitive' } },
        {
          item: {
            OR: [
              { name: { contains: term, mode: 'insensitive' } },
              { sku: { contains: term, mode: 'insensitive' } },
            ],
          },
        },
      ];
    }

    const [total, data] = await Promise.all([
      this.prisma.itemAlias.count({ where }),
      this.prisma.itemAlias.findMany({
        where,
        skip,
        take: limit,
        orderBy: { s10RawName: 'asc' },
        include: {
          item: {
            select: {
              id: true,
              sku: true,
              name: true,
              baseUnit: true,
              type: true,
              isActive: true,
              _count: {
                select: { aliases: true },
              },
            },
          },
        },
      }),
    ]);

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
      summary,
    };
  }

  // Registrar equivalencia o alias S10 para el item (soporta multiples alias por item 1:N)
  async createAlias(dto: CreateItemAliasDto) {
    const item = await this.findOne(dto.itemId);
    if ((item as { isActive?: boolean }).isActive === false) {
      throw new BadRequestException(
        'No se puede asociar un alias S10 a un insumo inactivo',
      );
    }

    const rawNameFormatted = dto.s10RawName.trim();

    const existing = await this.prisma.itemAlias.findFirst({
      where: {
        s10RawName: { equals: rawNameFormatted, mode: 'insensitive' },
      },
    });

    if (existing) {
      throw new ConflictException(
        'Ya existe un alias registrado con esa descripcion literal de S10',
      );
    }

    return this.prisma.itemAlias.create({
      data: {
        itemId: dto.itemId,
        s10RawName: rawNameFormatted,
        s10Code: dto.s10Code?.trim() || null,
        s10Unit: dto.s10Unit?.trim() || null,
        conversionFactor: dto.conversionFactor ?? 1.0,
      },
      include: {
        item: {
          select: {
            id: true,
            sku: true,
            name: true,
            baseUnit: true,
            type: true,
            isActive: true,
          },
        },
      },
    });
  }

  // Actualizar equivalencia de alias S10 existente
  async updateAlias(aliasId: string, dto: UpdateItemAliasDto) {
    const existing = await this.prisma.itemAlias.findUnique({
      where: { id: aliasId },
    });

    if (!existing) {
      throw new NotFoundException('Alias S10 no encontrado');
    }

    if (dto.itemId && dto.itemId !== existing.itemId) {
      const targetItem = await this.findOne(dto.itemId);
      if ((targetItem as { isActive?: boolean }).isActive === false) {
        throw new BadRequestException(
          'No se puede vincular el alias a un insumo inactivo',
        );
      }
    }

    const rawNameFormatted =
      dto.s10RawName !== undefined ? dto.s10RawName.trim() : undefined;
    if (rawNameFormatted !== undefined) {
      const conflict = await this.prisma.itemAlias.findFirst({
        where: {
          s10RawName: { equals: rawNameFormatted, mode: 'insensitive' },
          id: { not: aliasId },
        },
      });
      if (conflict) {
        throw new ConflictException(
          'Ya existe otro alias registrado con esa descripcion literal de S10',
        );
      }
    }

    return this.prisma.itemAlias.update({
      where: { id: aliasId },
      data: {
        itemId: dto.itemId ?? undefined,
        s10RawName: rawNameFormatted,
        s10Code:
          dto.s10Code !== undefined
            ? dto.s10Code
              ? dto.s10Code.trim()
              : null
            : undefined,
        s10Unit:
          dto.s10Unit !== undefined
            ? dto.s10Unit
              ? dto.s10Unit.trim()
              : null
            : undefined,
        conversionFactor:
          dto.conversionFactor !== undefined ? dto.conversionFactor : undefined,
      },
      include: {
        item: {
          select: {
            id: true,
            sku: true,
            name: true,
            baseUnit: true,
            type: true,
            isActive: true,
          },
        },
      },
    });
  }

  // Eliminar alias de S10
  async deleteAlias(aliasId: string) {
    const existing = await this.prisma.itemAlias.findUnique({
      where: { id: aliasId },
    });

    if (!existing) {
      throw new NotFoundException('Alias no encontrado');
    }

    await this.prisma.itemAlias.delete({
      where: { id: aliasId },
    });

    return { message: 'Alias eliminado exitosamente' };
  }

  // Listar alertas de insumos perecibles con existencias activas
  async getPerishableAlerts(warehouseId?: string) {
    const stockWhere: Record<string, unknown> = {
      physicalQty: { gt: 0 },
    };

    if (warehouseId && warehouseId !== 'ALL') {
      stockWhere.warehouseId = warehouseId;
    }

    const items = await this.prisma.item.findMany({
      where: {
        isActive: true,
        isPerishable: true,
        stocks: {
          some: stockWhere,
        },
      },
      include: {
        stocks: {
          where: stockWhere,
          include: {
            warehouse: {
              select: {
                id: true,
                name: true,
                type: true,
              },
            },
          },
        },
        purchaseDetails: {
          where: {
            purchase: {
              isReverted: false,
            },
          },
          orderBy: {
            purchase: {
              issueDate: 'desc',
            },
          },
          take: 1,
          include: {
            purchase: {
              select: {
                id: true,
                invoiceSeries: true,
                issueDate: true,
                supplier: {
                  select: {
                    id: true,
                    businessName: true,
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { name: 'asc' },
    });

    return items.map((item) => {
      const totalPhysicalQty = item.stocks.reduce(
        (acc, s) => acc + Number(s.physicalQty),
        0,
      );
      const lastPurchase = item.purchaseDetails[0]?.purchase;
      const lastPurchaseDate = lastPurchase?.issueDate ?? null;

      let daysInStorage: number | null = null;
      if (lastPurchaseDate) {
        const now = new Date();
        const diffTime = Math.abs(
          now.getTime() - new Date(lastPurchaseDate).getTime(),
        );
        daysInStorage = Math.floor(diffTime / (1000 * 60 * 60 * 24));
      }

      return {
        id: item.id,
        sku: item.sku,
        name: item.name,
        baseUnit: item.baseUnit,
        type: item.type,
        minStockAlert: Number(item.minStockAlert),
        isPerishable: item.isPerishable,
        totalPhysicalQty,
        lastPurchaseDate,
        daysInStorage,
        lastSupplier: lastPurchase?.supplier?.businessName ?? null,
        lastInvoiceSeries: lastPurchase?.invoiceSeries ?? null,
        stocks: item.stocks.map((s) => ({
          stockId: s.id,
          warehouseId: s.warehouseId,
          warehouseName: s.warehouse.name,
          warehouseType: s.warehouse.type,
          physicalQty: Number(s.physicalQty),
          averageCost: Number(s.averageCost),
        })),
      };
    });
  }

  // -------------------------------------------------------------------------
  // GESTOR DE CLASIFICACIONES PERSONALIZADAS (ITEM CATEGORIES)
  // -------------------------------------------------------------------------

  // Listar clasificaciones de insumos (por defecto solo activas)
  async findAllCategories(includeInactive = false) {
    const where = includeInactive ? {} : { isActive: true };

    return this.prisma.itemCategory.findMany({
      where,
      orderBy: { name: 'asc' },
      include: {
        _count: {
          select: { items: true },
        },
      },
    });
  }

  // Registrar nueva clasificacion personalizada
  async createCategory(dto: CreateItemCategoryDto) {
    const trimmedName = dto.name.trim();
    const formattedCode = dto.code ? dto.code.trim().toUpperCase() : null;

    const existingName = await this.prisma.itemCategory.findUnique({
      where: { name: trimmedName },
    });
    if (existingName) {
      throw new ConflictException(
        `Ya existe una clasificacion registrada con el nombre: ${trimmedName}`,
      );
    }

    if (formattedCode) {
      const existingCode = await this.prisma.itemCategory.findUnique({
        where: { code: formattedCode },
      });
      if (existingCode) {
        throw new ConflictException(
          `Ya existe una clasificacion registrada con el codigo: ${formattedCode}`,
        );
      }
    }

    return this.prisma.itemCategory.create({
      data: {
        name: trimmedName,
        code: formattedCode,
        description: dto.description ? dto.description.trim() : null,
        isActive: dto.isActive !== undefined ? dto.isActive : true,
      },
    });
  }

  // Actualizar datos de una clasificacion existente
  async updateCategory(id: string, dto: UpdateItemCategoryDto) {
    const category = await this.prisma.itemCategory.findUnique({
      where: { id },
    });
    if (!category) {
      throw new NotFoundException('Clasificacion no encontrada');
    }

    const trimmedName = dto.name !== undefined ? dto.name.trim() : undefined;
    const formattedCode =
      dto.code !== undefined
        ? dto.code ? dto.code.trim().toUpperCase() : null
        : undefined;

    if (trimmedName && trimmedName !== category.name) {
      const existingName = await this.prisma.itemCategory.findUnique({
        where: { name: trimmedName },
      });
      if (existingName) {
        throw new ConflictException(
          `Ya existe una clasificacion registrada con el nombre: ${trimmedName}`,
        );
      }
    }

    if (formattedCode && formattedCode !== category.code) {
      const existingCode = await this.prisma.itemCategory.findUnique({
        where: { code: formattedCode },
      });
      if (existingCode) {
        throw new ConflictException(
          `Ya existe una clasificacion registrada con el codigo: ${formattedCode}`,
        );
      }
    }

    return this.prisma.itemCategory.update({
      where: { id },
      data: {
        name: trimmedName,
        code: formattedCode,
        description:
          dto.description !== undefined
            ? dto.description ? dto.description.trim() : null
            : undefined,
        isActive: dto.isActive,
      },
    });
  }

  // Eliminar clasificacion (fisica si no tiene items, o desactivar si tiene dependencias)
  async removeCategory(id: string) {
    const category = await this.prisma.itemCategory.findUnique({
      where: { id },
      include: {
        _count: {
          select: { items: true },
        },
      },
    });

    if (!category) {
      throw new NotFoundException('Clasificacion no encontrada');
    }

    if (category._count.items > 0) {
      // Tiene items vinculados: desactivar logicamente para preservar integridad
      await this.prisma.itemCategory.update({
        where: { id },
        data: { isActive: false },
      });

      return {
        action: 'DEACTIVATED',
        message: `La clasificacion tiene ${category._count.items} insumo(s) asociado(s). Se ha desactivado logicamente para preservar la integridad del catalogo.`,
      };
    }

    // No tiene items asociados: eliminar fisicamente
    await this.prisma.itemCategory.delete({
      where: { id },
    });

    return {
      action: 'DELETED',
      message: 'Clasificacion eliminada exitosamente',
    };
  }
}
