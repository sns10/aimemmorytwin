// Content text that may carry figures as [[fig:data:image/svg+xml,...]] lines
// (see scripts/sslc_to_seed.py). Only SVG data URIs are rendered, as <img>, so no
// markup from the content ever reaches the DOM.
const FIG = /\[\[fig:(data:image\/svg\+xml,[^\]\n]*)\]\]/;

export function RichText({ text, className = "" }: { text: string; className?: string }) {
  const parts = text.split(FIG); // odd indexes are the captured figure URIs
  return (
    <span className={`whitespace-pre-wrap ${className}`}>
      {parts.map((p, i) =>
        i % 2 ? (
          <img
            key={i}
            src={p}
            alt="Figure"
            className="my-3 block max-h-72 w-full max-w-md rounded-lg border border-border bg-white object-contain"
          />
        ) : (
          p.trim() && <span key={i}>{p.trim()}</span>
        ),
      )}
    </span>
  );
}
