import { EyeIcon, EyeOffIcon } from "lucide-react";
import { type ClipboardEventHandler, useState } from "react";
import { Button } from "@/web/components/ui/button";
import { Input } from "@/web/components/ui/input";
import { tSiteDetail } from "@/web/i18n/en.site-detail";

const t = tSiteDetail.env;

type SecretInputProps = {
  id: string;
  value: string;
  placeholder?: string;
  label: string;
  onChange: (v: string) => void;
  onPaste?: ClipboardEventHandler<HTMLInputElement>;
};

/** Password input with a show/hide toggle (`aria-pressed`). */
export function SecretInput({ id: inputId, value, placeholder, label, onChange, onPaste }: SecretInputProps) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative flex-1">
      <Input
        id={inputId}
        aria-label={label}
        type={shown ? "text" : "password"}
        autoComplete="new-password"
        className="pr-9 pointer-coarse:pr-12"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onPaste={onPaste}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="absolute top-0.5 right-0.5 pointer-coarse:top-0 pointer-coarse:right-0"
        aria-label={shown ? t.hide : t.show}
        aria-pressed={shown}
        onClick={() => setShown(!shown)}
      >
        {shown ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
      </Button>
    </div>
  );
}
