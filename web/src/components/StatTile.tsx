// A headline figure with what it measures, as a row of tiles at the top of a page
function StatTile(props: { label: string; value: string; detail: string }) {
  return (
    <div className="rounded-xl bg-white px-4 py-4 sm:px-5">
      <div className="text-2xl font-semibold tracking-tight">{props.value}</div>
      <div className="mt-0.5 text-xs text-muted sm:text-sm">{props.label}</div>
      <div className="mt-1 text-xs text-muted">{props.detail}</div>
    </div>
  );
}

export default StatTile;
