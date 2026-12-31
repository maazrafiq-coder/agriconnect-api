import { Controller, Get, NotFoundException, Param, UseGuards } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { StockService } from './stock.service';

@Controller('stock')
export class StockController {
  constructor(private stock: StockService, private prisma: PrismaService) {}

  // GET /stock/admin/inconsistencies - receipts whose quantities do not add up
  @Get('admin/inconsistencies')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  inconsistencies() { return this.stock.inconsistencies(); }

  // GET /stock/receipts/:id - stored, on hold and free quantity (owner, warehouse, staff)
  @Get('receipts/:id')
  @UseGuards(JwtAuthGuard)
  async receipt(@Param('id') id: string, @CurrentUser() user: { id: string; role: string }) {
    const r = await this.prisma.warehouseReceipt.findUnique({ where: { id }, select: { ownerId: true, warehouse: { select: { userId: true } } } });
    if (!r) throw new NotFoundException('Receipt not found');
    if (r.ownerId !== user.id && r.warehouse.userId !== user.id && !['ADMIN', 'MODERATOR'].includes(user.role)) throw new NotFoundException('Receipt not found');
    const [p, holds] = await Promise.all([
      this.stock.position(this.prisma, id),
      this.prisma.stockHold.findMany({ where: { receiptId: id, status: 'ACTIVE' }, select: { id: true, kind: true, quantityTons: true, createdAt: true } }),
    ]);
    return { receiptId: id, receivedTons: +p.received, storedTons: +p.balance, heldTons: +p.held, availableTons: +p.available, legacyLien: p.legacyLien, consistent: p.consistent, holds: holds.map((h) => ({ ...h, quantityTons: +h.quantityTons })) };
  }
}
