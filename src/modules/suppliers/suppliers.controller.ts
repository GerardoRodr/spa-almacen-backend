import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFiles,
  BadRequestException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { Role } from '@prisma/client';
import { SuppliersService } from './suppliers.service.js';
import { DocumentsService } from '../documents/documents.service.js';
import { CreateSupplierDto } from './dto/create-supplier.dto.js';
import { UpdateSupplierDto } from './dto/update-supplier.dto.js';
import { SupplierFilterDto } from './dto/supplier-filter.dto.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';

@ApiTags('Proveedores')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('suppliers')
export class SuppliersController {
  constructor(
    private readonly suppliersService: SuppliersService,
    private readonly documentsService: DocumentsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Listar proveedores con paginacion y busqueda' })
  @ApiResponse({ status: 200, description: 'Listado de proveedores obtenido correctamente' })
  findAll(@Query() filter: SupplierFilterDto) {
    return this.suppliersService.findAll(filter);
  }

  @Post()
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.MODERATOR, Role.WAREHOUSE_KEEPER)
  @ApiOperation({ summary: 'Registrar nuevo proveedor comercial con RUC de 11 digitos' })
  @ApiResponse({ status: 201, description: 'Proveedor registrado exitosamente' })
  @ApiResponse({ status: 403, description: 'Rol sin permisos para registrar datos financieros' })
  @ApiResponse({ status: 409, description: 'Numero de RUC ya registrado' })
  create(
    @Body() dto: CreateSupplierDto,
    @CurrentUser() user?: { id: string; role: Role },
  ) {
    return this.suppliersService.create(dto, user);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Obtener detalle de un proveedor por identificador' })
  @ApiResponse({ status: 200, description: 'Detalle de proveedor encontrado' })
  @ApiResponse({ status: 404, description: 'Proveedor no encontrado' })
  findOne(@Param('id') id: string) {
    return this.suppliersService.findOne(id);
  }

  @Put(':id')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.MODERATOR)
  @ApiOperation({ summary: 'Actualizar informacion de un proveedor' })
  @ApiResponse({ status: 200, description: 'Proveedor actualizado exitosamente' })
  @ApiResponse({ status: 404, description: 'Proveedor no encontrado' })
  @ApiResponse({ status: 409, description: 'Numero de RUC en conflicto' })
  update(@Param('id') id: string, @Body() dto: UpdateSupplierDto) {
    return this.suppliersService.update(id, dto);
  }

  @Delete(':id')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.MODERATOR)
  @ApiOperation({ summary: 'Eliminar proveedor duplicado sin compras asociadas' })
  @ApiResponse({ status: 200, description: 'Proveedor eliminado exitosamente' })
  @ApiResponse({ status: 400, description: 'El proveedor tiene compras asociadas' })
  @ApiResponse({ status: 404, description: 'Proveedor no encontrado' })
  remove(@Param('id') id: string) {
    return this.suppliersService.remove(id);
  }

  @Post(':id/attachments')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.MODERATOR)
  @UseInterceptors(
    FileFieldsInterceptor([
      { name: 'files', maxCount: 10 },
      { name: 'file', maxCount: 1 },
    ]),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: { type: 'string', format: 'binary' },
          description: 'Archivos PDF o imagenes (JPG, PNG, WebP) a adjuntar al proveedor',
        },
        file: {
          type: 'string',
          format: 'binary',
          description: 'Archivo unico alternativo (PDF o imagen)',
        },
      },
    },
  })
  @ApiOperation({
    summary: 'Adjuntar fichas RUC, cotizaciones o catalogos (PDF o imagenes WebP) a un proveedor',
  })
  @ApiResponse({ status: 201, description: 'Adjuntos cargados exitosamente' })
  @ApiResponse({ status: 400, description: 'Archivo faltante, formato invalido o limite excedido' })
  uploadAttachments(
    @Param('id') id: string,
    @UploadedFiles()
    uploaded: {
      files?: Array<{
        buffer?: Buffer;
        originalname?: string;
        mimetype?: string;
        size?: number;
      }>;
      file?: Array<{
        buffer?: Buffer;
        originalname?: string;
        mimetype?: string;
        size?: number;
      }>;
    },
    @CurrentUser() user?: { id: string; role: Role },
  ) {
    const allFiles = [...(uploaded?.files ?? []), ...(uploaded?.file ?? [])];
    if (allFiles.length === 0) {
      throw new BadRequestException(
        'Debe proporcionar al menos un archivo para adjuntar al proveedor',
      );
    }

    return this.documentsService.uploadMultiple(
      allFiles,
      { supplierId: id, isConfidential: false },
      user,
    );
  }

  @Delete(':id/attachments/:attachmentId')
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.MODERATOR)
  @ApiOperation({
    summary: 'Eliminar un adjunto fisico y su registro DocumentAttachment de un proveedor',
  })
  @ApiResponse({ status: 200, description: 'Adjunto eliminado exitosamente' })
  @ApiResponse({ status: 404, description: 'Adjunto no encontrado para este proveedor' })
  removeAttachment(
    @Param('id') id: string,
    @Param('attachmentId') attachmentId: string,
  ) {
    return this.documentsService.removeSupplierAttachment(id, attachmentId);
  }
}
