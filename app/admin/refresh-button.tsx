import { RefreshCw } from "lucide-react";

export default function RefreshButton({
  onClick,
  disabled,
  label = "Refresh",
}: {
  onClick: () => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      className="staff-refresh td-icon"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <RefreshCw size={17} aria-hidden="true" />
    </button>
  );
}
