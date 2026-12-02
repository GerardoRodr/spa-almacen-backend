import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

export class DeletePurchaseDto {
  @ApiProperty({
    example: 'Comprobante registrado por error administrativo y validado para depuracion',
    description: 'Motivo obligatorio de la eliminacion fisica de la compra',
  })
  @IsString({ message: 'El motivo de eliminacion debe ser una cadena de texto' })
  @IsNotEmpty({ message: 'El motivo de eliminacion es obligatorio' })
  @MinLength(5, {
    message: 'El motivo de eliminacion debe tener al menos 5 caracteres',
  })
  @MaxLength(500, {
    message: 'El motivo de eliminacion no puede exceder 500 caracteres',
  })
  deletionReason: string;
}
