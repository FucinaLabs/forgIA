export function useSidebar() {
  const preference = useCookie<string>("forgia-sidebar", {
    default: () => "open",
    sameSite: "lax",
    maxAge: 31536000,
  });
  const collapsed = useState<boolean>(
    "forgia-sidebar-collapsed",
    () => preference.value === "closed",
  );
  return {
    collapsed,
    toggle: () => {
      collapsed.value = !collapsed.value;
      preference.value = collapsed.value ? "closed" : "open";
    },
  };
}
