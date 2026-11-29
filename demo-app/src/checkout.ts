// Demo storefront: server-side checkout using the Flagsmith Node SDK against a self-hosted instance.
import Flagsmith from 'flagsmith-nodejs';

const flagsmith = new Flagsmith({
  environmentKey: process.env.FLAGSMITH_ENVIRONMENT_KEY ?? '',
  apiUrl: process.env.FLAGSMITH_API_URL ?? 'http://localhost:8000/api/v1/',
});

export async function renderCheckout(userId: string): Promise<string> {
  const flags = await flagsmith.getIdentityFlags(userId);

  if (flags.isFeatureEnabled('new_checkout')) {
    // A/B test "One-page checkout": the variant serves "one_page", the control "classic".
    return flags.getFeatureValue('new_checkout') === 'one_page' ? 'one-page checkout' : 'classic checkout';
  }
  if (flags.isFeatureEnabled('legacy_cart')) {
    return 'legacy multi-step cart';
  }
  return 'classic checkout';
}

export async function applyDiscount(userId: string, total: number): Promise<number> {
  const flags = await flagsmith.getIdentityFlags(userId);

  // A one-letter typo: this key does not exist, so the SDK returns false everywhere
  // and the discount silently never applies. Nothing fails at build time or runtime.
  if (flags.isFeatureEnabled('new_chekout')) {
    return total * 0.9;
  }
  return total;
}
