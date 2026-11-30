// A4: a word with a dotted underline; tap or hover shows what it means.
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { lookupTerm, splitTerms, type GlossaryTerm } from "@/lib/glossary";

export function Term({ children, term }: { children: React.ReactNode; term?: string | GlossaryTerm }) {
  const g = typeof term === "object" ? term : lookupTerm(term ?? (typeof children === "string" ? children : ""));
  if (!g) return <>{children}</>;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="underline decoration-dotted decoration-from-font underline-offset-2 cursor-help text-inherit"
          data-testid={`term-${g.term.toLowerCase().replace(/\s+/g, "-")}`}
        >
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 text-sm" data-testid="term-meaning">
        <p className="font-medium">{g.term}</p>
        <p className="text-muted-foreground mt-1">{g.meaning}</p>
      </PopoverContent>
    </Popover>
  );
}

/** Plain text with each glossary word explained on tap (first use of each). */
export function ExplainedText({ text }: { text: string }) {
  return (
    <>
      {splitTerms(text).map((p, i) => (typeof p === "string" ? <span key={i}>{p}</span> : <Term key={i} term={p.term}>{p.text}</Term>))}
    </>
  );
}
