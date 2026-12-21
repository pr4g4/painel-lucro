import { redirect } from "next/navigation";
import { getSessao } from "@/lib/auth/sessao";
import { FormLogin } from "./form";

export const maxDuration = 30;
export const preferredRegion = "iad1"; // junto do banco (us-east-1): pedido 13
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ volta?: string }> }) {
  const s = await getSessao();
  if (s.usuarioId) redirect("/");
  const { volta } = await searchParams;
  return (
    <main className="min-h-screen flex items-center justify-center p-4">
      <div className="card w-full max-w-sm p-6">
        <h1 className="text-2xl font-extrabold mb-1 marca" style={{ fontSize: "1.6rem" }}>Painel de Lucro</h1>
        <p className="text-sm text-ink-2 mb-5">Lucro líquido em tempo quase real. Entre com seu usuário e senha.</p>
        <FormLogin volta={volta ?? "/"} />
      </div>
    </main>
  );
}
