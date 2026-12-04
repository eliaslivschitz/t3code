import whatsAppLogo from "./whatsapp.svg";

export function WhatsAppIcon({ className }: { readonly className?: string }) {
  return (
    <img
      alt=""
      aria-hidden="true"
      className={className ?? "size-4"}
      width={24}
      height={24}
      src={whatsAppLogo}
    />
  );
}
