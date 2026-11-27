// Demo storefront: client-side UI using the Flagsmith React SDK.
import flagsmith from 'flagsmith';
import { useFlags } from 'flagsmith/react';

export function App() {
  const { dark_mode, promo_banner } = useFlags(['dark_mode', 'promo_banner']);

  return (
    <main className={dark_mode.enabled ? 'theme-dark' : 'theme-light'}>
      {promo_banner.enabled && <div className="banner">{String(promo_banner.value)}</div>}
      <ProductGrid />
      {flagsmith.hasFeature('beta_reviews') && <Reviews />}
    </main>
  );
}

function ProductGrid() {
  return <section>Products</section>;
}

function Reviews() {
  return <section>Reviews (beta)</section>;
}
