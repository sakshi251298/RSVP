import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Join class names, with later Tailwind utilities beating earlier ones.
 *
 * `clsx` flattens the conditionals; `twMerge` resolves the conflicts. Without
 * the second half, `cn("p-4", "p-6")` emits both and the winner is whichever
 * the generated stylesheet happens to order last — which is why every
 * component here takes a `className` and funnels it through this rather than
 * concatenating. A caller's `p-6` must be able to override a component's
 * built-in `p-4`.
 *
 * This is the name and the location the shadcn CLI expects (`@/lib/utils`), so
 * `pnpm dlx shadcn@latest add <component>` drops a new component in and it
 * works without hand-editing imports.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
