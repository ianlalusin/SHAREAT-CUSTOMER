import { WifiLoginForm } from "@/components/wifi/WifiLoginForm";

// Public captive-portal page: the router redirects the diner's phone here with ?fas=<base64>.
export default async function WifiPage({
  searchParams,
}: {
  searchParams: Promise<{ fas?: string | string[] }>;
}) {
  const { fas } = await searchParams;
  // fas is passed through untouched; the login API validates it.
  return <WifiLoginForm fas={typeof fas === "string" ? fas : ""} />;
}
