import { Controller, Get, Patch, Post, Param, Body, Query, UseGuards } from '@nestjs/common';
import { ReasonDto } from './seller-invoice.service';
import { OrdersService } from './offers.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RequireApproved } from '../common/guards/approved-user.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { OrderStatus } from '@prisma/client';

@Controller('orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  // GET /orders?role=seller|buyer&status=...
  @Get()
  @UseGuards(JwtAuthGuard)
  findAll(
    @CurrentUser('id') userId: string,
    @Query('role') role: 'seller' | 'buyer' = 'buyer',
    @Query('status') status?: string,
  ) {
    return this.ordersService.findAll(userId, role, status);
  }

  // GET /orders/admin/summary — server-side revenue / status totals
  @Get('admin/summary')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  adminSummary() {
    return this.ordersService.getAdminSummary();
  }

  // GET /orders/admin — admin view all orders
  @Get('admin')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  adminOrders(
    @Query('status') status?: string,
    @Query('page') page = 1,
    @Query('limit') limit = 20,
  ) {
    return this.ordersService.getAdminOrders(status, +page, Math.min(Math.max(+limit || 20, 1), 200));
  }

  // GET /orders/:id/activity - chronological activity trail (buyer, seller, staff)
  @Get(':id/activity')
  @UseGuards(JwtAuthGuard)
  activity(@Param('id') id: string, @CurrentUser('id') userId: string, @CurrentUser('role') role: string) {
    return this.ordersService.activity(id, userId, role);
  }

  // GET /orders/:id
  @Get(':id')
  @UseGuards(JwtAuthGuard)
  findOne(@Param('id') id: string, @CurrentUser('id') userId: string) {
    return this.ordersService.findOne(id, userId);
  }

  // PATCH /orders/:id/status
  @Patch(':id/status')
  @RequireApproved()
  updateStatus(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Body('status') status: OrderStatus,
    @Body('note') note?: string,
  ) {
    return this.ordersService.updateStatus(id, userId, status, note);
  }

  // POST /orders/:id/accept - the seller accepts an order that is awaiting acceptance (idempotent)
  @Post(':id/accept')
  @RequireApproved()
  accept(@Param('id') id: string, @CurrentUser('id') userId: string) {
    return this.ordersService.accept(id, userId);
  }

  // POST /orders/:id/decline  { reason } - the seller declines it; the quantity goes back on the listing
  @Post(':id/decline')
  @RequireApproved()
  decline(@Param('id') id: string, @CurrentUser('id') userId: string, @Body() dto: ReasonDto) {
    return this.ordersService.decline(id, userId, dto.reason);
  }

  // PATCH /orders/admin/:id/resolve-dispute
  @Patch('admin/:id/resolve-dispute')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  resolveDispute(
    @Param('id') id: string,
    @CurrentUser('id') adminId: string,
    @Body('resolution') resolution: 'completed' | 'cancelled',
    @Body('note') note: string,
  ) {
    return this.ordersService.adminResolveDispute(id, adminId, resolution, note);
  }
}
