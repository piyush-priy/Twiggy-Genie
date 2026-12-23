import type { LucideIcon, LucideProps } from "lucide-react";

// Dark Reader adds an inline stroke variable to server-rendered SVGs.
// Limit the exception to the SVG itself so React still checks surrounding markup.
export function AppIcon({ icon: Icon, ...props }: LucideProps & { icon: LucideIcon }) {
  return <Icon {...props} suppressHydrationWarning />;
}
