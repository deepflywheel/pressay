export interface BillingApplicationTypes {
  readonly plans: object;
  readonly entitlement: object;
  readonly createOrderRequest: object;
  readonly createOrderResponse: object;
  readonly listOrdersRequest: object;
  readonly listOrdersResponse: object;
  readonly orderDetailResponse: object;
  readonly orderStatusResponse: object;
  readonly portalSessionResponse: object;
}

export interface BillingApplication<
  Types extends BillingApplicationTypes,
> {
  plans(): Promise<Types['plans']>;
  entitlement(userId: string): Promise<Types['entitlement']>;
  createOrder(
    userId: string,
    request: Types['createOrderRequest'],
  ): Promise<{
    readonly created: boolean;
    readonly response: Types['createOrderResponse'];
  }>;
  listOrders(
    userId: string,
    request: Types['listOrdersRequest'],
  ): Promise<Types['listOrdersResponse']>;
  orderDetail(
    userId: string,
    orderId: string,
  ): Promise<Types['orderDetailResponse']>;
  orderStatus(
    userId: string,
    orderId: string,
  ): Promise<Types['orderStatusResponse']>;
  reconcileAndFulfillOrder(
    userId: string,
    orderId: string,
  ): Promise<Types['orderStatusResponse']>;
  createPortalSession(
    userId: string,
  ): Promise<Types['portalSessionResponse']>;
}
