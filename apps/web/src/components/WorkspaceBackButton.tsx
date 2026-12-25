import { useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { Button } from "./ui/button";

export function WorkspaceBackButton({ onClick }: { readonly onClick: () => void }) {
  const gt = useGT();
  return (
    <div className="flex shrink-0 items-center gap-2 [-webkit-app-region:no-drag]">
      <Button
        size="sm"
        variant="ghost"
        aria-label={gt("Back")}
        title={gt("Back")}
        onClick={onClick}
      >
        <ArrowLeftIcon className="size-4" />
        <span className="hidden @md:inline">{gt("Back")}</span>
      </Button>
      <span aria-hidden="true" className="h-4 w-px bg-border" />
    </div>
  );
}
