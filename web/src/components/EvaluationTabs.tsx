import { EVALUATION_TABS, type EvaluationTab } from "../lib/evaluationTabs";

function EvaluationTabs(props: { current: EvaluationTab }) {
  return (
    <nav aria-label="Evaluation views" className="mb-6 flex gap-1 border-b border-line">
      {EVALUATION_TABS.map((tab) => {
        const active = tab.href === props.current;
        return (
          <a
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={`-mb-px border-b-2 px-3 py-2 text-sm transition-colors ${
              active ? "border-forest font-medium text-forest" : "border-transparent text-muted hover:text-forest"
            }`}
          >
            {tab.label}
          </a>
        );
      })}
    </nav>
  );
}

export default EvaluationTabs;
