import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { Button } from "~/components/ui/button";

interface ShowHiddenButtonProps {
  /** What the button shows and hides, such as "completed". */
  label: string;
  count: number;
  shown: boolean;
  onToggle: () => void;
}

/** Shows and hides the part of a page that is hidden by default. */
export function ShowHiddenButton({
  label,
  count,
  shown,
  onToggle,
}: ShowHiddenButtonProps) {
  if (count === 0) return null;

  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-muted-foreground -ml-2.5 h-11 lg:ml-5.5 lg:h-8"
      onClick={onToggle}
      aria-expanded={shown}
    >
      {shown ? <ChevronDownIcon /> : <ChevronRightIcon />}
      {`${shown ? "Hide" : "Show"} ${label} (${count})`}
    </Button>
  );
}
