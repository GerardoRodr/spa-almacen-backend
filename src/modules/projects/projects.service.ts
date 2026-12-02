import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import {
  ProjectStatus,
  Role,
  WarehouseType,
  TransferStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { StorageService } from '../documents/storage.service.js';
import { CreateProjectDto } from './dto/create-project.dto.js';
import { UpdateProjectDto } from './dto/update-project.dto.js';
import { ProjectFilterDto } from './dto/project-filter.dto.js';
import { IngestS10Dto } from './dto/ingest-s10.dto.js';
import { AllocateStockDto } from './dto/allocate-stock.dto.js';
import { ReleaseStockDto } from './dto/release-stock.dto.js';
import { LiquidateProjectDto } from './dto/liquidate-project.dto.js';
import { CreateProjectRequirementDto } from './dto/create-project-requirement.dto.js';
import { UpdateProjectRequirementDto } from './dto/update-project-requirement.dto.js';
import { S10ParserService } from './s10-parser.service.js';

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly s10ParserService: S10ParserService,
    @Optional() private readonly storageService?: StorageService,
  ) {}

  // Listar obras civiles registradas segun rol y permisos de usuario
  async findAll(filter: ProjectFilterDto, user: { id: string; role: Role }) {
    const where: Prisma.ProjectWhereInput = {};

    if (filter.status) {
      where.status = filter.status;
    }

    if (filter.search) {
      const term = filter.search.trim();
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { budgetCode: { contains: term, mode: 'insensitive' } },
      ];
    }

    // Para almaceneros se restringe a proyectos cuyo almacen tenga asignado
    if (user.role === Role.WAREHOUSE_KEEPER) {
      const userWarehouses = await this.prisma.userWarehouse.findMany({
        where: { userId: user.id },
        select: { warehouseId: true },
      });
      const allowedIds = userWarehouses.map((uw) => uw.warehouseId);
      where.warehouse = {
        id: { in: allowedIds },
      };
    }

    return this.prisma.project.findMany({
      where,
      include: {
        warehouse: {
          select: { id: true, name: true, type: true, isActive: true },
        },
        _count: {
          select: { requirements: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  // Consultar detalle completo de un proyecto civil
  async findOne(id: string, user: { id: string; role: Role }) {
    const project = await this.prisma.project.findUnique({
      where: { id },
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
        requirements: {
          include: {
            item: {
              select: {
                id: true,
                sku: true,
                name: true,
                baseUnit: true,
                type: true,
              },
            },
          },
          orderBy: { item: { name: 'asc' } },
        },
        _count: {
          select: { transfers: true, movements: true, requirements: true },
        },
      },
    });

    if (!project) {
      throw new NotFoundException('Proyecto civil no encontrado');
    }

    // Validar permiso si el usuario es almacenero
    if (user.role === Role.WAREHOUSE_KEEPER) {
      if (!project.warehouse) {
        throw new ForbiddenException(
          'No tiene autorizacion para acceder a este proyecto',
        );
      }
      const userWh = await this.prisma.userWarehouse.findUnique({
        where: {
          userId_warehouseId: {
            userId: user.id,
            warehouseId: project.warehouse.id,
          },
        },
      });
      if (!userWh) {
        throw new ForbiddenException(
          'No tiene autorizacion para acceder al almacen asignado a este proyecto',
        );
      }
    }

    return project;
  }

  // Helper para validar que un almacen de obra existente pueda vincularse a un proyecto
  private async validateTargetProjectWarehouse(
    tx: Prisma.TransactionClient,
    warehouseId: string,
    currentProjectId?: string,
  ) {
    const targetWarehouse = await tx.warehouse.findUnique({
      where: { id: warehouseId },
    });

    if (!targetWarehouse) {
      throw new NotFoundException('El almacen seleccionado no existe');
    }

    if (targetWarehouse.type !== WarehouseType.PROJECT_SITE) {
      throw new BadRequestException(
        'Solo se pueden asignar almacenes de tipo Obra (PROJECT_SITE) a un proyecto',
      );
    }

    if (!targetWarehouse.isActive) {
      throw new BadRequestException(
        `El almacen "${targetWarehouse.name}" se encuentra inactivo`,
      );
    }

    if (
      targetWarehouse.projectId !== null &&
      targetWarehouse.projectId !== currentProjectId
    ) {
      throw new ConflictException(
        `El almacen "${targetWarehouse.name}" ya esta asignado a otro proyecto`,
      );
    }

    return targetWarehouse;
  }

  // Helper de validacion estricta de integridad antes de desvincular un almacen de proyecto
  private async ensureWarehouseCanBeUnlinked(
    tx: Prisma.TransactionClient,
    warehouseId: string,
    warehouseName: string,
  ) {
    const stocks = await tx.stock.findMany({
      where: { warehouseId },
      select: { physicalQty: true, reservedQty: true },
    });

    const totalPhysical = stocks.reduce(
      (acc, s) => acc + Number(s.physicalQty),
      0,
    );
    const totalReserved = stocks.reduce(
      (acc, s) => acc + Number(s.reservedQty),
      0,
    );

    if (totalPhysical > 0 || totalReserved > 0) {
      throw new ConflictException(
        `No se puede cambiar el almacen "${warehouseName}": mantiene existencias fisicas (${totalPhysical}) o reservadas (${totalReserved}). Transfiera o liquide el stock antes de desvincularlo.`,
      );
    }

    const openCustodies = await tx.toolCustody.count({
      where: {
        warehouseId,
        returnDate: null,
        isReverted: false,
      },
    });

    if (openCustodies > 0) {
      throw new ConflictException(
        `No se puede cambiar el almacen "${warehouseName}": tiene ${openCustodies} prestamo(s) de herramientas sin devolver.`,
      );
    }

    const activeTransfers = await tx.transfer.count({
      where: {
        OR: [
          { originWarehouseId: warehouseId },
          { destWarehouseId: warehouseId },
        ],
        status: {
          in: [TransferStatus.PENDING, TransferStatus.IN_TRANSIT],
        },
      },
    });

    if (activeTransfers > 0) {
      throw new ConflictException(
        `No se puede cambiar el almacen "${warehouseName}": participa en ${activeTransfers} transferencia(s) en estado PENDING o IN_TRANSIT.`,
      );
    }
  }

  // Registrar nuevo proyecto civil y vincular un almacen existente o crear su almacen temporal
  async create(dto: CreateProjectDto) {
    const nameFormatted = dto.name.trim();

    const existingProject = await this.prisma.project.findFirst({
      where: { name: { equals: nameFormatted, mode: 'insensitive' } },
    });

    if (existingProject) {
      throw new ConflictException(
        'Ya existe un proyecto registrado con ese nombre',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.warehouseId) {
        await this.validateTargetProjectWarehouse(tx, dto.warehouseId);
      }

      // 1. Crear el proyecto civil
      const project = await tx.project.create({
        data: {
          name: nameFormatted,
          budgetCode: dto.budgetCode?.trim() || null,
          status: dto.status ?? ProjectStatus.PLANNING,
        },
      });

      // 2. Vincular almacen existente o crear almacen temporal automatico
      let warehouse;
      if (dto.warehouseId) {
        warehouse = await tx.warehouse.update({
          where: { id: dto.warehouseId },
          data: { projectId: project.id },
        });
      } else {
        let preferredWhName = dto.warehouseName?.trim();
        if (!preferredWhName) {
          if (
            project.name.toLowerCase().startsWith('obra ') ||
            project.name.toLowerCase().startsWith('almacen ')
          ) {
            preferredWhName = `Almacen ${project.name}`;
          } else {
            preferredWhName = `Almacen Obra ${project.name}`;
          }
        }
        let finalWhName = preferredWhName;

        const existingWh = await tx.warehouse.findFirst({
          where: { name: finalWhName },
        });
        if (existingWh) {
          finalWhName = `${preferredWhName} - ${project.id.slice(0, 8)}`;
        }

        warehouse = await tx.warehouse.create({
          data: {
            name: finalWhName,
            type: WarehouseType.PROJECT_SITE,
            isTemporary: true,
            isActive: true,
            projectId: project.id,
          },
        });
      }

      return {
        ...project,
        warehouse: {
          id: warehouse.id,
          name: warehouse.name,
        },
      };
    });
  }

  // Actualizar informacion general, estado y almacen asignado del proyecto civil
  async update(id: string, dto: UpdateProjectDto) {
    const project = await this.prisma.project.findUnique({
      where: { id },
      include: { warehouse: true },
    });
    if (!project) {
      throw new NotFoundException('Proyecto civil no encontrado');
    }

    if (dto.name && dto.name.trim() !== project.name) {
      const duplicate = await this.prisma.project.findFirst({
        where: {
          name: { equals: dto.name.trim(), mode: 'insensitive' },
          id: { not: id },
        },
      });
      if (duplicate) {
        throw new ConflictException(
          'Ya existe otro proyecto registrado con ese nombre',
        );
      }
    }

    const isChangingWarehouse =
      dto.warehouseId !== undefined &&
      dto.warehouseId !== project.warehouse?.id;

    if (!isChangingWarehouse) {
      return this.prisma.project.update({
        where: { id },
        data: {
          name: dto.name ? dto.name.trim() : undefined,
          budgetCode:
            dto.budgetCode !== undefined ? dto.budgetCode.trim() : undefined,
          status: dto.status,
        },
        include: {
          warehouse: {
            select: { id: true, name: true, type: true, isActive: true },
          },
        },
      });
    }

    return this.prisma.$transaction(async (tx) => {
      await this.validateTargetProjectWarehouse(tx, dto.warehouseId!, id);

      if (project.warehouse) {
        await this.ensureWarehouseCanBeUnlinked(
          tx,
          project.warehouse.id,
          project.warehouse.name,
        );
        await tx.warehouse.update({
          where: { id: project.warehouse.id },
          data: { projectId: null },
        });
      }

      await tx.warehouse.update({
        where: { id: dto.warehouseId! },
        data: { projectId: id },
      });

      return tx.project.update({
        where: { id },
        data: {
          name: dto.name ? dto.name.trim() : undefined,
          budgetCode:
            dto.budgetCode !== undefined ? dto.budgetCode.trim() : undefined,
          status: dto.status,
        },
        include: {
          warehouse: {
            select: { id: true, name: true, type: true, isActive: true },
          },
        },
      });
    });
  }

  // Ingesta de presupuesto S10 via payload estructurado JSON
  async ingestS10(id: string, dto: IngestS10Dto) {
    const project = await this.prisma.project.findUnique({ where: { id } });
    if (!project) {
      throw new NotFoundException('Proyecto civil no encontrado');
    }

    if (
      project.status === ProjectStatus.LIQUIDATED ||
      project.status === ProjectStatus.ARCHIVED
    ) {
      throw new BadRequestException(
        'No se pueden cargar requerimientos a un proyecto en estado LIQUIDATED o ARCHIVED',
      );
    }

    // Filtrar partidas de mano de obra (01) o subcontratos (04)
    const validResources = dto.resources.filter(
      (r) => !this.s10ParserService.isDiscardedResource(r.s10Code, r.s10RawName),
    );

    // Cargar diccionarios de homologacion y catalogo maestro
    const [aliases, items] = await Promise.all([
      this.prisma.itemAlias.findMany({
        where: { item: { isActive: true } },
        include: { item: true },
      }),
      this.prisma.item.findMany({
        where: { isActive: true },
      }),
    ]);

    const aliasByName = new Map<string, (typeof aliases)[0]>();
    const aliasByCode = new Map<string, (typeof aliases)[0]>();
    for (const a of aliases) {
      aliasByName.set(a.s10RawName.trim().toUpperCase(), a);
      if (a.s10Code?.trim()) {
        aliasByCode.set(a.s10Code.trim().toUpperCase(), a);
      }
    }

    const itemByName = new Map<string, (typeof items)[0]>();
    const itemBySku = new Map<string, (typeof items)[0]>();
    const itemById = new Map<string, (typeof items)[0]>();
    for (const item of items) {
      itemByName.set(item.name.trim().toUpperCase(), item);
      itemBySku.set(item.sku.trim().toUpperCase(), item);
      itemById.set(item.id, item);
    }

    const mappedDemands = new Map<
      string,
      { baseQty: number; s10UnitPrice?: number }
    >();
    const unmappedItems: Array<{
      s10Code?: string;
      s10RawName: string;
      s10Unit?: string;
      quantity: number;
      unitPrice?: number;
      suggestedType?: 'CONSUMABLE' | 'ASSET_TOOL';
    }> = [];

    for (const res of validResources) {
      const cleanRawName = res.s10RawName.trim().toUpperCase();
      const cleanCode = res.s10Code?.trim().toUpperCase();

      let matchedItemId: string | undefined;
      let conversionFactor = 1.0;

      // 1. Intento por alias exacto con descripcion cruda
      if (aliasByName.has(cleanRawName)) {
        const alias = aliasByName.get(cleanRawName)!;
        matchedItemId = alias.itemId;
        conversionFactor = Number(alias.conversionFactor);
      } else if (cleanCode && aliasByCode.has(cleanCode)) {
        // 2. Intento por alias con codigo S10
        const alias = aliasByCode.get(cleanCode)!;
        matchedItemId = alias.itemId;
        conversionFactor = Number(alias.conversionFactor);
      } else if (itemByName.has(cleanRawName)) {
        // 3. Intento por nombre directo en catalogo maestro
        const it = itemByName.get(cleanRawName)!;
        matchedItemId = it.id;
      } else if (itemBySku.has(cleanRawName)) {
        // 4. Intento por SKU directo
        const it = itemBySku.get(cleanRawName)!;
        matchedItemId = it.id;
      }

      const rawPrice = res.unitPrice ?? res.s10UnitPrice;
      let normalizedUnitPrice: number | undefined;
      if (
        rawPrice !== undefined &&
        rawPrice !== null &&
        !isNaN(Number(rawPrice)) &&
        Number(rawPrice) > 0
      ) {
        normalizedUnitPrice =
          conversionFactor > 0
            ? Number((Number(rawPrice) / conversionFactor).toFixed(4))
            : Number(Number(rawPrice).toFixed(4));
      }

      if (matchedItemId) {
        const baseQty = Number((res.quantity * conversionFactor).toFixed(4));
        const prev = mappedDemands.get(matchedItemId);
        const accumulatedQty = prev
          ? Number((prev.baseQty + baseQty).toFixed(4))
          : baseQty;
        const resolvedUnitPrice = normalizedUnitPrice ?? prev?.s10UnitPrice;
        mappedDemands.set(matchedItemId, {
          baseQty: accumulatedQty,
          s10UnitPrice: resolvedUnitPrice,
        });
      } else {
        let suggestedType = res.suggestedType;
        if (!suggestedType && cleanCode) {
          if (cleanCode.startsWith('02')) {
            suggestedType = 'CONSUMABLE';
          } else if (cleanCode.startsWith('03')) {
            suggestedType = 'ASSET_TOOL';
          }
        }

        unmappedItems.push({
          s10Code: res.s10Code,
          s10RawName: res.s10RawName,
          s10Unit: res.s10Unit,
          quantity: res.quantity,
          unitPrice: rawPrice,
          suggestedType,
        });
      }
    }

    const mode = dto.mode ?? 'REPLACE';

    // Persistir o actualizar ProjectRequirement y KPIs en transaccion atomica
    let requirementsCreatedOrUpdated = 0;
    await this.prisma.$transaction(async (tx) => {
      // 1. Actualizar metadatos y KPIs financieros en Project
      await tx.project.update({
        where: { id },
        data: {
          budgetCode: dto.budgetCode?.trim() || undefined,
          s10Location: dto.s10Location ?? undefined,
          s10Ubigeo: dto.s10Ubigeo ?? undefined,
          s10BudgetDate: dto.s10BudgetDate ? new Date(dto.s10BudgetDate) : undefined,
          s10TotalBudget: dto.s10TotalBudget !== undefined ? dto.s10TotalBudget : undefined,
          s10MaterialsBudget: dto.s10MaterialsBudget !== undefined ? dto.s10MaterialsBudget : undefined,
          s10EquipmentBudget: dto.s10EquipmentBudget !== undefined ? dto.s10EquipmentBudget : undefined,
          s10LaborBudget: dto.s10LaborBudget !== undefined ? dto.s10LaborBudget : undefined,
          s10SubcontractsBudget: dto.s10SubcontractsBudget !== undefined ? dto.s10SubcontractsBudget : undefined,
        },
      });

      // 2. Persistir o actualizar ProjectRequirement
      for (const [itemId, demand] of mappedDemands.entries()) {
        const existingReq = await tx.projectRequirement.findUnique({
          where: {
            projectId_itemId: {
              projectId: id,
              itemId,
            },
          },
        });

        if (existingReq) {
          const newRequired =
            mode === 'ACCUMULATE'
              ? Number(
                  (Number(existingReq.requiredQty) + demand.baseQty).toFixed(4),
                )
              : demand.baseQty;

          if (newRequired < Number(existingReq.allocatedQty)) {
            const item = itemById.get(itemId);
            const itemName = item?.name ?? itemId;
            const itemSku = item?.sku ?? 'N/A';
            throw new BadRequestException(
              `No se puede actualizar el requerimiento del insumo "${itemName}" (SKU: ${itemSku}): la nueva cantidad requerida (${newRequired}) es menor que el stock actualmente reservado en almacen central (${existingReq.allocatedQty}). Libere o ajuste las reservas del insumo antes de reducir el requerimiento presupuestado.`,
            );
          }

          await tx.projectRequirement.update({
            where: { id: existingReq.id },
            data: {
              requiredQty: newRequired,
              s10UnitPrice:
                demand.s10UnitPrice !== undefined
                  ? demand.s10UnitPrice
                  : existingReq.s10UnitPrice,
            },
          });
        } else {
          await tx.projectRequirement.create({
            data: {
              projectId: id,
              itemId,
              requiredQty: demand.baseQty,
              allocatedQty: 0,
              consumedQty: 0,
              s10UnitPrice: demand.s10UnitPrice ?? null,
            },
          });
        }
        requirementsCreatedOrUpdated++;
      }
    });

    return {
      projectId: id,
      totalProcessed: dto.resources.length,
      mappedCount: mappedDemands.size,
      unmappedCount: unmappedItems.length,
      unmappedItems,
      requirementsCreatedOrUpdated,
    };
  }

  // Importacion de archivo delimitado S10 (CSV / TXT) con persistencia en disco
  async importS10File(
    id: string,
    file: { buffer?: Buffer; originalname?: string },
  ) {
    if (!file || !file.buffer) {
      throw new BadRequestException('Archivo no proporcionado o vacio');
    }

    const projectBefore = await this.prisma.project.findUnique({
      where: { id },
      select: { id: true, s10FilePath: true },
    });

    const parseResult = this.s10ParserService.parseS10Buffer(file.buffer);

    const ingestResult = await this.ingestS10(id, {
      budgetCode: parseResult.projectMetadata?.code ?? parseResult.s10ProjectCode,
      s10Location:
        parseResult.projectMetadata?.location ??
        parseResult.budgetSummary.location,
      s10Ubigeo:
        parseResult.projectMetadata?.ubigeo ?? parseResult.budgetSummary.ubigeo,
      s10BudgetDate:
        parseResult.projectMetadata?.budgetDate ??
        parseResult.budgetSummary.budgetDate,
      s10TotalBudget: parseResult.budgetSummary.totalDirectCost,
      s10MaterialsBudget: parseResult.budgetSummary.materialsTotal,
      s10EquipmentBudget: parseResult.budgetSummary.equipmentTotal,
      s10LaborBudget: parseResult.budgetSummary.laborTotal,
      s10SubcontractsBudget: parseResult.budgetSummary.subcontractsTotal,
      resources: parseResult.resources,
      mode: 'REPLACE',
    });

    const fileName = file.originalname?.trim() || `presupuesto-s10-${id}.csv`;
    const uploadedAt = new Date();
    let savedStoredPath: string | null = projectBefore?.s10FilePath ?? null;

    if (this.storageService) {
      const saved = await this.storageService.saveS10File(
        file.buffer,
        id,
        fileName,
      );
      savedStoredPath = saved.storedPath;

      if (
        projectBefore?.s10FilePath &&
        projectBefore.s10FilePath !== savedStoredPath
      ) {
        await this.storageService.deleteFile(projectBefore.s10FilePath);
      }
    }

    await this.prisma.project.update({
      where: { id },
      data: {
        s10FilePath: savedStoredPath,
        s10FileName: fileName,
        s10UploadedAt: uploadedAt,
      },
    });

    return {
      projectId: id,
      s10ProjectCode: parseResult.s10ProjectCode,
      s10ProjectName: parseResult.s10ProjectName,
      s10FileName: fileName,
      s10UploadedAt: uploadedAt,
      totalRowsParsed: parseResult.totalRowsParsed,
      materialsAndEquipmentRows: parseResult.materialsAndEquipmentRows,
      budgetSummary: parseResult.budgetSummary,
      mappedItems: ingestResult.mappedCount,
      unmappedItems: ingestResult.unmappedItems,
      requirementsCreatedOrUpdated: ingestResult.requirementsCreatedOrUpdated,
    };
  }

  // Obtener stream de descarga protegida del archivo S10 guardado
  async getS10FileStream(id: string, user: { id: string; role: Role }) {
    const project = await this.findOne(id, user);

    if (!project.s10FilePath) {
      throw new NotFoundException(
        'El proyecto no tiene un archivo S10 almacenado',
      );
    }

    if (!this.storageService) {
      throw new BadRequestException(
        'El servicio de almacenamiento local no esta disponible',
      );
    }

    const { stream } = this.storageService.getFileStream(project.s10FilePath);
    const fileName = project.s10FileName || `presupuesto-s10-${id}.csv`;
    const mimeType = fileName.toLowerCase().endsWith('.txt')
      ? 'text/plain; charset=utf-8'
      : 'text/csv; charset=utf-8';

    return {
      stream,
      fileName,
      mimeType,
    };
  }

  // Eliminar archivo S10 guardado en disco y limpiar metadatos del proyecto
  async deleteS10File(id: string) {
    const project = await this.prisma.project.findUnique({
      where: { id },
      select: { id: true, s10FilePath: true, s10FileName: true },
    });

    if (!project) {
      throw new NotFoundException('Proyecto civil no encontrado');
    }

    if (!project.s10FilePath && !project.s10FileName) {
      throw new NotFoundException(
        'El proyecto no tiene un archivo S10 almacenado',
      );
    }

    if (project.s10FilePath && this.storageService) {
      await this.storageService.deleteFile(project.s10FilePath);
    }

    await this.prisma.project.update({
      where: { id },
      data: {
        s10FilePath: null,
        s10FileName: null,
        s10UploadedAt: null,
      },
    });

    return {
      deleted: true,
      projectId: id,
      message: 'Archivo S10 eliminado exitosamente',
    };
  }

  // Generar la Matriz de Brechas (Gap Analysis) en tiempo real
  async getGapAnalysis(id: string, user: { id: string; role: Role }) {
    const project = await this.findOne(id, user);

    const requirements = await this.prisma.projectRequirement.findMany({
      where: { projectId: id },
      include: {
        item: {
          select: {
            id: true,
            sku: true,
            name: true,
            baseUnit: true,
            type: true,
          },
        },
        project: {
          select: { id: true, name: true },
        },
      },
      orderBy: { item: { name: 'asc' } },
    });

    if (requirements.length === 0) {
      return {
        projectId: id,
        projectName: project.name ?? '',
        budgetSummary: {
          totalBudgetPEN: Number(project.s10TotalBudget ?? 0),
          materialsBudgetPEN: Number(project.s10MaterialsBudget ?? 0),
          equipmentBudgetPEN: Number(project.s10EquipmentBudget ?? 0),
          laborBudgetPEN: Number(project.s10LaborBudget ?? 0),
          subcontractsBudgetPEN: Number(project.s10SubcontractsBudget ?? 0),
          totalRequiredItemsCount: 0,
          totalDeficitEstimatedCostPEN: 0,
        },
        analysis: [],
      };
    }

    const itemIds = requirements.map((r) => r.itemId);

    // 1. Consultar menor costo unitario historico de compra activa en PurchaseDetail
    const purchaseDetails = await this.prisma.purchaseDetail.findMany({
      where: {
        itemId: { in: itemIds },
        purchase: { isReverted: false },
      },
      select: { itemId: true, unitCostBasePEN: true },
    });

    const minHistoricalCostMap = new Map<string, number>();
    for (const pd of purchaseDetails) {
      const cost = Number(pd.unitCostBasePEN);
      if (cost > 0) {
        const currentMin = minHistoricalCostMap.get(pd.itemId);
        if (currentMin === undefined || cost < currentMin) {
          minHistoricalCostMap.set(pd.itemId, cost);
        }
      }
    }

    // 2. Obtener almacenes de tipo CENTRAL activos
    const centralWarehouses = await this.prisma.warehouse.findMany({
      where: {
        type: WarehouseType.CENTRAL,
        isActive: true,
      },
      select: { id: true },
    });
    const centralWarehouseIds = centralWarehouses.map((w) => w.id);

    // 3. Consultar stocks en almacenes centrales y en el almacen de obra
    const targetWarehouseIds = [...centralWarehouseIds];
    if (
      project.warehouse?.id &&
      !targetWarehouseIds.includes(project.warehouse.id)
    ) {
      targetWarehouseIds.push(project.warehouse.id);
    }

    const allStocks = await this.prisma.stock.findMany({
      where: {
        warehouseId: { in: targetWarehouseIds },
        itemId: { in: itemIds },
      },
    });

    const centralAvailableMap = new Map<string, number>();
    const siteStockMap = new Map<string, (typeof allStocks)[0]>();
    const centralStocksByItem = new Map<string, Array<(typeof allStocks)[0]>>();

    for (const s of allStocks) {
      if (centralWarehouseIds.includes(s.warehouseId)) {
        const available = Math.max(
          0,
          Number(s.physicalQty) - Number(s.reservedQty),
        );
        const current = centralAvailableMap.get(s.itemId) ?? 0;
        centralAvailableMap.set(
          s.itemId,
          Number((current + available).toFixed(4)),
        );

        const list = centralStocksByItem.get(s.itemId) ?? [];
        list.push(s);
        centralStocksByItem.set(s.itemId, list);
      }

      if (project.warehouse && s.warehouseId === project.warehouse.id) {
        siteStockMap.set(s.itemId, s);
      }
    }

    let totalDeficitEstimatedCostPEN = 0;

    const analysis = requirements.map((req) => {
      const requiredQty = Number(req.requiredQty);
      const allocatedQty = Number(req.allocatedQty);
      const consumedQty = Number(req.consumedQty);

      // Cantidad pendiente por abastecer
      const pendingToSupply = Math.max(
        0,
        Number((requiredQty - allocatedQty - consumedQty).toFixed(4)),
      );

      // Porcentaje de cumplimiento
      const fulfillmentPercentage =
        requiredQty > 0
          ? Math.min(
              100,
              Number(
                (((allocatedQty + consumedQty) / requiredQty) * 100).toFixed(1),
              ),
            )
          : 100;

      // Stock disponible consolidado en Almacenes Centrales
      const centralAvailableStock =
        centralAvailableMap.get(req.itemId) ?? 0;

      // Deficit a comprar para satisfacer lo pendiente
      const purchaseDeficit = Math.max(
        0,
        Number((pendingToSupply - centralAvailableStock).toFixed(4)),
      );

      // Acumulacion del costo estimado de deficit si existe precio unitario S10
      if (purchaseDeficit > 0 && req.s10UnitPrice) {
        totalDeficitEstimatedCostPEN +=
          purchaseDeficit * Number(req.s10UnitPrice);
      }

      // Indicadores de Precios:
      // a) Menor precio historico de compra
      const minHist = minHistoricalCostMap.get(req.itemId);
      const minHistoricalUnitCost =
        minHist !== undefined ? minHist.toFixed(4) : null;

      // b) Costo promedio ponderado vigente (obra o referencia central)
      let weightedAverageCost: string | null = null;
      const siteStock = siteStockMap.get(req.itemId);
      if (siteStock && Number(siteStock.averageCost) > 0) {
        weightedAverageCost = Number(siteStock.averageCost).toFixed(4);
      } else {
        const cStocks = centralStocksByItem.get(req.itemId) ?? [];
        const totalCentralPhysical = cStocks.reduce(
          (acc, s) => acc + Number(s.physicalQty),
          0,
        );
        if (totalCentralPhysical > 0) {
          const totalVal = cStocks.reduce(
            (acc, s) => acc + Number(s.physicalQty) * Number(s.averageCost),
            0,
          );
          const avg = totalVal / totalCentralPhysical;
          weightedAverageCost = avg > 0 ? avg.toFixed(4) : null;
        } else if (cStocks.length > 0) {
          const firstVal = cStocks.find((s) => Number(s.averageCost) > 0);
          weightedAverageCost = firstVal
            ? Number(firstVal.averageCost).toFixed(4)
            : null;
        }
      }

      // c) Precio presupuestado en expediente S10
      const s10BudgetUnitPrice =
        req.s10UnitPrice !== null && req.s10UnitPrice !== undefined
          ? Number(req.s10UnitPrice).toFixed(4)
          : null;

      return {
        requirementId: req.id,
        itemId: req.itemId,
        sku: req.item.sku,
        itemName: req.item.name,
        baseUnit: req.item.baseUnit,
        requiredQty: requiredQty.toFixed(4),
        allocatedQty: allocatedQty.toFixed(4),
        consumedQty: consumedQty.toFixed(4),
        pendingToSupply: pendingToSupply.toFixed(4),
        fulfillmentPercentage,
        centralAvailableStock: centralAvailableStock.toFixed(4),
        purchaseDeficit: purchaseDeficit.toFixed(4),
        minHistoricalUnitCost,
        weightedAverageCost,
        s10BudgetUnitPrice,
      };
    });

    const projectName = project.name ?? requirements[0]?.project?.name ?? '';

    return {
      projectId: id,
      projectName,
      budgetSummary: {
        totalBudgetPEN: Number(project.s10TotalBudget ?? 0),
        materialsBudgetPEN: Number(project.s10MaterialsBudget ?? 0),
        equipmentBudgetPEN: Number(project.s10EquipmentBudget ?? 0),
        laborBudgetPEN: Number(project.s10LaborBudget ?? 0),
        subcontractsBudgetPEN: Number(project.s10SubcontractsBudget ?? 0),
        totalRequiredItemsCount: requirements.length,
        totalDeficitEstimatedCostPEN: Number(
          totalDeficitEstimatedCostPEN.toFixed(2),
        ),
      },
      analysis,
    };
  }

  // Reservar stock logico en Almacen Central para el proyecto (Opcion A)
  async allocateStock(id: string, dto: AllocateStockDto) {
    const project = await this.prisma.project.findUnique({ where: { id } });
    if (!project) {
      throw new NotFoundException('Proyecto civil no encontrado');
    }

    if (
      project.status === ProjectStatus.LIQUIDATED ||
      project.status === ProjectStatus.ARCHIVED
    ) {
      throw new BadRequestException(
        'No se pueden reservar existencias para un proyecto liquidado o archivado',
      );
    }

    const centralWarehouse = await this.prisma.warehouse.findUnique({
      where: { id: dto.centralWarehouseId },
    });
    if (!centralWarehouse) {
      throw new NotFoundException('Almacen central no encontrado');
    }
    if (centralWarehouse.type !== WarehouseType.CENTRAL) {
      throw new BadRequestException(
        'El almacen especificado para la reserva debe ser de tipo CENTRAL',
      );
    }
    if (!centralWarehouse.isActive) {
      throw new BadRequestException('El almacen central no se encuentra activo');
    }

    const requirement = await this.prisma.projectRequirement.findUnique({
      where: {
        projectId_itemId: {
          projectId: id,
          itemId: dto.itemId,
        },
      },
    });
    if (!requirement) {
      throw new BadRequestException(
        'El insumo no forma parte de los requerimientos presupuestados del proyecto',
      );
    }

    const stock = await this.prisma.stock.findUnique({
      where: {
        warehouseId_itemId: {
          warehouseId: dto.centralWarehouseId,
          itemId: dto.itemId,
        },
      },
    });

    const currentPhysical = stock ? Number(stock.physicalQty) : 0;
    const currentReserved = stock ? Number(stock.reservedQty) : 0;
    const availableStock = currentPhysical - currentReserved;

    if (availableStock < dto.quantityToAllocate) {
      throw new BadRequestException(
        `Stock disponible insuficiente en el almacen central para realizar la reserva. Disponible: ${availableStock.toFixed(4)}, Solicitado: ${dto.quantityToAllocate}`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const newReserved = Number(
        (currentReserved + dto.quantityToAllocate).toFixed(4),
      );

      await tx.stock.update({
        where: {
          warehouseId_itemId: {
            warehouseId: dto.centralWarehouseId,
            itemId: dto.itemId,
          },
        },
        data: {
          reservedQty: newReserved,
        },
      });

      const newAllocated = Number(
        (Number(requirement.allocatedQty) + dto.quantityToAllocate).toFixed(4),
      );

      await tx.projectRequirement.update({
        where: { id: requirement.id },
        data: {
          allocatedQty: newAllocated,
        },
      });

      return {
        projectId: id,
        itemId: dto.itemId,
        allocatedQty: newAllocated.toFixed(4),
        centralWarehouseAvailableStock: (
          availableStock - dto.quantityToAllocate
        ).toFixed(4),
      };
    });
  }

  // Liberar stock reservado en Almacen Central
  async releaseStock(id: string, dto: ReleaseStockDto) {
    const project = await this.prisma.project.findUnique({ where: { id } });
    if (!project) {
      throw new NotFoundException('Proyecto civil no encontrado');
    }

    const centralWarehouse = await this.prisma.warehouse.findUnique({
      where: { id: dto.centralWarehouseId },
    });
    if (!centralWarehouse) {
      throw new NotFoundException('Almacen central no encontrado');
    }
    if (centralWarehouse.type !== WarehouseType.CENTRAL) {
      throw new BadRequestException(
        'El almacen especificado para liberar reserva debe ser de tipo CENTRAL',
      );
    }

    const requirement = await this.prisma.projectRequirement.findUnique({
      where: {
        projectId_itemId: {
          projectId: id,
          itemId: dto.itemId,
        },
      },
    });
    if (!requirement) {
      throw new BadRequestException(
        'El insumo no forma parte de los requerimientos presupuestados del proyecto',
      );
    }

    const currentAllocated = Number(requirement.allocatedQty);
    if (currentAllocated < dto.quantityToRelease) {
      throw new BadRequestException(
        `La cantidad a liberar (${dto.quantityToRelease}) supera la cantidad reservada para el proyecto (${currentAllocated})`,
      );
    }

    const stock = await this.prisma.stock.findUnique({
      where: {
        warehouseId_itemId: {
          warehouseId: dto.centralWarehouseId,
          itemId: dto.itemId,
        },
      },
    });

    const currentReserved = stock ? Number(stock.reservedQty) : 0;
    if (currentReserved < dto.quantityToRelease) {
      throw new BadRequestException(
        `La cantidad a liberar (${dto.quantityToRelease}) supera la reserva registrada en el almacen central (${currentReserved})`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const newReserved = Number(
        (currentReserved - dto.quantityToRelease).toFixed(4),
      );

      await tx.stock.update({
        where: {
          warehouseId_itemId: {
            warehouseId: dto.centralWarehouseId,
            itemId: dto.itemId,
          },
        },
        data: {
          reservedQty: newReserved,
        },
      });

      const newAllocated = Number(
        (currentAllocated - dto.quantityToRelease).toFixed(4),
      );

      await tx.projectRequirement.update({
        where: { id: requirement.id },
        data: {
          allocatedQty: newAllocated,
        },
      });

      return {
        projectId: id,
        itemId: dto.itemId,
        allocatedQty: newAllocated.toFixed(4),
        releasedQty: dto.quantityToRelease.toFixed(4),
      };
    });
  }

  // Protocolo formal de liquidacion y cierre de obra
  async liquidate(id: string, dto?: LiquidateProjectDto) {
    const project = await this.prisma.project.findUnique({
      where: { id },
      include: { warehouse: true },
    });

    if (!project) {
      throw new NotFoundException('Proyecto civil no encontrado');
    }

    if (project.status === ProjectStatus.LIQUIDATED) {
      throw new ConflictException('El proyecto ya ha sido liquidado');
    }

    const errorMessages: string[] = [];
    const warehouse = project.warehouse;

    if (warehouse) {
      // Condicion 1: Stock fisico cero en el almacen de obra
      const stocks = await this.prisma.stock.findMany({
        where: { warehouseId: warehouse.id },
      });
      const totalPhysical = stocks.reduce(
        (acc, s) => acc + Number(s.physicalQty),
        0,
      );
      if (totalPhysical > 0) {
        errorMessages.push(
          `No se puede liquidar la obra: existen ${totalPhysical} unidades de stock fisico remanente en el almacen de obra`,
        );
      }

      // Condicion 2: Cero prestamos de herramientas abiertos
      const openCustodies = await this.prisma.toolCustody.count({
        where: {
          warehouseId: warehouse.id,
          returnDate: null,
        },
      });
      if (openCustodies > 0) {
        errorMessages.push(
          `No se puede liquidar la obra: existen ${openCustodies} vales de herramientas pendientes de devolucion`,
        );
      }

      // Condicion 3: Cero transferencias en transito o pendientes
      const pendingTransfers = await this.prisma.transfer.count({
        where: {
          OR: [
            { originWarehouseId: warehouse.id },
            { destWarehouseId: warehouse.id },
          ],
          status: {
            in: [TransferStatus.PENDING, TransferStatus.IN_TRANSIT],
          },
        },
      });
      if (pendingTransfers > 0) {
        errorMessages.push(
          `No se puede liquidar la obra: existen ${pendingTransfers} transferencias en transito o pendientes`,
        );
      }

      if (errorMessages.length > 0) {
        throw new BadRequestException(errorMessages);
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updatedProject = await tx.project.update({
        where: { id },
        data: {
          status: ProjectStatus.LIQUIDATED,
        },
      });

      let warehouseDeactivated: { id: string; isActive: boolean } | null = null;
      if (warehouse) {
        const updatedWarehouse = await tx.warehouse.update({
          where: { id: warehouse.id },
          data: {
            isActive: false,
          },
        });
        warehouseDeactivated = {
          id: updatedWarehouse.id,
          isActive: updatedWarehouse.isActive,
        };
      }

      return {
        id: updatedProject.id,
        name: updatedProject.name,
        status: updatedProject.status,
        liquidatedAt: new Date(),
        notes: dto?.liquidationNotes?.trim() || null,
        warehouseDeactivated,
      };
    });
  }

  // -------------------------------------------------------------------------
  // EDICION MANUAL DE LA MATRIZ DE BRECHAS (PROJECT REQUIREMENTS)
  // -------------------------------------------------------------------------

  // Agregar manualmente un insumo a la matriz de requerimientos del proyecto
  async addRequirement(projectId: string, dto: CreateProjectRequirementDto) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
    });
    if (!project) {
      throw new NotFoundException('Proyecto civil no encontrado');
    }
    if (
      project.status === ProjectStatus.LIQUIDATED ||
      project.status === ProjectStatus.ARCHIVED
    ) {
      throw new BadRequestException(
        'No se pueden modificar requerimientos de un proyecto liquidado o archivado',
      );
    }

    const item = await this.prisma.item.findUnique({
      where: { id: dto.itemId },
    });
    if (!item || item.isActive === false) {
      throw new NotFoundException(
        'El insumo seleccionado no existe o se encuentra inactivo en el catalogo',
      );
    }

    const existing = await this.prisma.projectRequirement.findUnique({
      where: {
        projectId_itemId: {
          projectId,
          itemId: dto.itemId,
        },
      },
    });
    if (existing) {
      throw new ConflictException(
        `El insumo "${item.name}" (${item.sku}) ya existe en la matriz del proyecto`,
      );
    }

    return this.prisma.projectRequirement.create({
      data: {
        projectId,
        itemId: dto.itemId,
        requiredQty: Number(dto.requiredQty),
        allocatedQty: 0,
        consumedQty: 0,
        s10UnitPrice:
          dto.s10UnitPrice !== undefined && dto.s10UnitPrice !== null
            ? Number(dto.s10UnitPrice)
            : null,
      },
      include: {
        item: {
          select: {
            id: true,
            sku: true,
            name: true,
            baseUnit: true,
            type: true,
          },
        },
      },
    });
  }

  // Editar cantidad requerida, precio referencial S10 o reasignar insumo de la matriz
  async updateRequirement(
    projectId: string,
    reqId: string,
    dto: UpdateProjectRequirementDto,
  ) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
    });
    if (!project) {
      throw new NotFoundException('Proyecto civil no encontrado');
    }
    if (
      project.status === ProjectStatus.LIQUIDATED ||
      project.status === ProjectStatus.ARCHIVED
    ) {
      throw new BadRequestException(
        'No se pueden modificar requerimientos de un proyecto liquidado o archivado',
      );
    }

    const req = await this.prisma.projectRequirement.findUnique({
      where: { id: reqId },
    });
    if (!req || req.projectId !== projectId) {
      throw new NotFoundException(
        'El requerimiento especificado no pertenece a este proyecto',
      );
    }

    const allocated = Number(req.allocatedQty);
    const consumed = Number(req.consumedQty);

    if (dto.requiredQty !== undefined && Number(dto.requiredQty) < allocated) {
      throw new BadRequestException(
        `La cantidad requerida (${dto.requiredQty}) no puede ser menor al stock actualmente reservado (${allocated})`,
      );
    }

    if (dto.itemId && dto.itemId !== req.itemId) {
      if (allocated > 0 || consumed > 0) {
        throw new BadRequestException(
          'No se puede reasignar el insumo porque esta fila ya tiene stock reservado o consumido',
        );
      }

      const newItem = await this.prisma.item.findUnique({
        where: { id: dto.itemId },
      });
      if (!newItem || newItem.isActive === false) {
        throw new NotFoundException(
          'El nuevo insumo seleccionado no existe o se encuentra inactivo',
        );
      }

      const duplicate = await this.prisma.projectRequirement.findUnique({
        where: {
          projectId_itemId: {
            projectId,
            itemId: dto.itemId,
          },
        },
      });
      if (duplicate && duplicate.id !== reqId) {
        throw new ConflictException(
          `El insumo "${newItem.name}" (${newItem.sku}) ya se encuentra registrado en otra fila de la matriz`,
        );
      }
    }

    return this.prisma.projectRequirement.update({
      where: { id: reqId },
      data: {
        itemId: dto.itemId ?? undefined,
        requiredQty:
          dto.requiredQty !== undefined ? Number(dto.requiredQty) : undefined,
        s10UnitPrice:
          dto.s10UnitPrice !== undefined
            ? dto.s10UnitPrice !== null
              ? Number(dto.s10UnitPrice)
              : null
            : undefined,
      },
      include: {
        item: {
          select: {
            id: true,
            sku: true,
            name: true,
            baseUnit: true,
            type: true,
          },
        },
      },
    });
  }

  // Eliminar una fila de requerimiento de la matriz (si allocatedQty == 0 y consumedQty == 0)
  async deleteRequirement(projectId: string, reqId: string) {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
    });
    if (!project) {
      throw new NotFoundException('Proyecto civil no encontrado');
    }
    if (
      project.status === ProjectStatus.LIQUIDATED ||
      project.status === ProjectStatus.ARCHIVED
    ) {
      throw new BadRequestException(
        'No se pueden eliminar requerimientos de un proyecto liquidado o archivado',
      );
    }

    const req = await this.prisma.projectRequirement.findUnique({
      where: { id: reqId },
    });
    if (!req || req.projectId !== projectId) {
      throw new NotFoundException(
        'El requerimiento especificado no pertenece a este proyecto',
      );
    }

    if (Number(req.allocatedQty) > 0 || Number(req.consumedQty) > 0) {
      throw new BadRequestException(
        'No se puede eliminar este requerimiento porque ya tiene stock reservado o consumido en obra',
      );
    }

    await this.prisma.projectRequirement.delete({
      where: { id: reqId },
    });

    return {
      deleted: true,
      id: reqId,
      message: 'Requerimiento eliminado exitosamente de la matriz del proyecto',
    };
  }
}
