import type { LifecycleAsset } from 'shared';

/** Every affected asset by its full name; a long inventory scrolls instead of being truncated. */
export function LifecycleInventory({ label, assets }: { label: string; assets: LifecycleAsset[] }) {
  return (
    <ul
      aria-label={label}
      className="max-h-40 min-w-0 overflow-y-auto rounded-md border p-2 text-sm"
    >
      {assets.map((asset) => (
        <li key={asset.id} className="whitespace-normal break-all" title={asset.name}>
          {asset.name}
        </li>
      ))}
    </ul>
  );
}
