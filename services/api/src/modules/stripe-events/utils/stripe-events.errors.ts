export class StripeEventClaimLostError extends Error {
  constructor() {
    super("Stripe event claim was taken over before it was marked processed.");
    this.name = "StripeEventClaimLostError";
  }
}
