import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

// Desglose valorizado de transferencias por ruta origen -> destino
export class DashboardTransferRouteDto {
  @ApiProperty({ description: 'UUID del almacen de origen' })
  originWarehouseId!: string;

  @ApiProperty({ description: 'Nombre del almacen de origen' })
  originWarehouseName!: string;

  @ApiProperty({ description: 'Tipo del almacen de origen (CENTRAL | PROJECT_SITE)' })
  originWarehouseType!: string;

  @ApiProperty({ description: 'UUID del almacen de destino' })
  destWarehouseId!: string;

  @ApiProperty({ description: 'Nombre del almacen de destino' })
  destWarehouseName!: string;

  @ApiProperty({ description: 'Tipo del almacen de destino (CENTRAL | PROJECT_SITE)' })
  destWarehouseType!: string;

  @ApiProperty({ description: 'Cantidad total de guias activas en esta ruta' })
  transferCount!: number;

  @ApiProperty({ description: 'Cantidad de guias completadas o recibidas con discrepancia' })
  completedCount!: number;

  @ApiProperty({ description: 'Cantidad de guias pendientes o en transito' })
  inTransitCount!: number;

  @ApiProperty({ description: 'Monto total despachado en Soles (PEN) para la ruta' })
  totalAmountPEN!: number;

  @ApiProperty({ description: 'Monto recepcionado en destino en Soles (PEN)' })
  completedAmountPEN!: number;

  @ApiProperty({ description: 'Monto actualmente en transito en Soles (PEN)' })
  inTransitAmountPEN!: number;

  @ApiProperty({ description: 'Monto de mermas o discrepancias en Soles (PEN)' })
  discrepancyAmountPEN!: number;

  @ApiPropertyOptional({
    description: 'Fecha del ultimo despacho registrado en la ruta',
    nullable: true,
  })
  lastDispatchedAt?: string | null;
}

// Resumen consolidado de transferencias valorizadas entre almacenes
export class DashboardTransferSummaryDto {
  @ApiProperty({ description: 'Almacen consultado o ALL para consolidado general' })
  warehouseId!: string;

  @ApiProperty({ description: 'Nombre del almacen o consolidado' })
  warehouseName!: string;

  @ApiProperty({ description: 'Cantidad total de transferencias activas (excluye CANCELLED)' })
  totalTransfers!: number;

  @ApiProperty({ description: 'Cantidad de transferencias completadas o con discrepancia' })
  completedTransfers!: number;

  @ApiProperty({ description: 'Cantidad de transferencias pendientes o en transito' })
  inTransitTransfers!: number;

  @ApiProperty({ description: 'Monto total transferido en Soles (PEN)' })
  totalAmountPEN!: number;

  @ApiProperty({ description: 'Monto recepcionado en destino en Soles (PEN)' })
  completedAmountPEN!: number;

  @ApiProperty({ description: 'Monto actualmente en transito en Soles (PEN)' })
  inTransitAmountPEN!: number;

  @ApiProperty({ description: 'Monto acumulado de mermas en transito en Soles (PEN)' })
  discrepancyAmountPEN!: number;

  @ApiProperty({ description: 'Monto despachado desde la sede consultada en Soles (PEN)' })
  outgoingAmountPEN!: number;

  @ApiProperty({ description: 'Monto ingresado hacia la sede consultada en Soles (PEN)' })
  incomingAmountPEN!: number;

  @ApiProperty({ type: [DashboardTransferRouteDto] })
  routes!: DashboardTransferRouteDto[];
}
