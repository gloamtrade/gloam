"use client";

/**
 * The Solana and Starknet sides of the app's pages (SolanaOr), each fetched
 * only when it is shown. A server page hands every side to SolanaOr at once,
 * and the browser downloads each component a page names, shown or not: an EVM
 * visitor fetched the Solana and Starknet screens, @solana/kit with them, on
 * every page that has them. Named through here, a page names only these small
 * wrappers, and a side's code comes when Solana or Starknet is the network
 * picked. The sides themselves are unchanged.
 */
import dynamic from "next/dynamic";

/** Where a side shows while its code arrives: the calm shape the pages already use. */
function SideSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true">
      <div className="gl-card h-[260px] motion-safe:animate-pulse" />
      <div className="gl-card h-[380px] motion-safe:animate-pulse xl:h-[190px]" />
    </div>
  );
}

// Each side renders only in the browser: the server never knows the saved
// network (NetworkProvider starts on the default), so it never rendered one.
export const SolanaPortfolioSide = dynamic(() => import("./SolanaPortfolioView").then((m) => m.SolanaPortfolioView), {
  ssr: false,
  loading: SideSkeleton,
});
export const StarknetPortfolioSide = dynamic(() => import("./StarknetPortfolioView").then((m) => m.StarknetPortfolioView), {
  ssr: false,
  loading: SideSkeleton,
});
export const SolanaPayrollSide = dynamic(() => import("./SolanaPayrollView").then((m) => m.SolanaPayrollPage), {
  ssr: false,
  loading: SideSkeleton,
});
export const StarknetPayrollSide = dynamic(() => import("./StarknetPayrollView").then((m) => m.StarknetPayrollPage), {
  ssr: false,
  loading: SideSkeleton,
});
export const SolanaProveSide = dynamic(() => import("./SolanaProve").then((m) => m.SolanaProve), {
  ssr: false,
  loading: SideSkeleton,
});
export const StarknetProveSide = dynamic(() => import("./StarknetProve").then((m) => m.StarknetProve), {
  ssr: false,
  loading: SideSkeleton,
});
