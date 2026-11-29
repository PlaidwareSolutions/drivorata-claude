import { useState } from "react";
import { Link } from "wouter";
import { Check, Circle, CircleDot } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

// STU-2: "Step N of M" with the one thing to do next. The same card shows on
// the student's bookings page and at the top of the admin profile.

export interface JourneyStepView {
  key: string;
  label: string;
  status: "done" | "now" | "next";
  detail: string | null;
  action: string | null;
  href: string | null;
  override?: { done: boolean; note: string; by: string; at: string } | null;
  overridden?: boolean;
}

export interface JourneyView {
  enrollmentId: number;
  audience: "TEEN" | "ADULT";
  steps: JourneyStepView[];
  current: number;
  total: number;
  complete: boolean;
  summary: string;
  studentName?: string;
  packageName?: string | null;
  /** SHOP-1: out of hours of some kind, and an add-on gives more. */
  suggestion?: { packageId: number; name: string; priceCents: number; message: string } | null;
}

function StepIcon({ status }: { status: JourneyStepView["status"] }) {
  if (status === "done") return <Check className="h-4 w-4 text-primary shrink-0" />;
  if (status === "now") return <CircleDot className="h-4 w-4 text-primary shrink-0" />;
  return <Circle className="h-4 w-4 text-muted-foreground shrink-0" />;
}

export function JourneyCard({ journey, title, onOverride, compact }: {
  journey: JourneyView;
  title?: string;
  /** Admins only: mark a step done / not done with a note, or clear (null). */
  onOverride?: (step: string, done: boolean | null, note: string) => void;
  compact?: boolean;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const now = journey.steps.find((s) => s.status === "now");
  const pct = Math.round((journey.steps.filter((s) => s.status === "done").length / Math.max(1, journey.total)) * 100);
  return (
    <Card className="mb-6" data-testid={`card-journey-${journey.enrollmentId}`}>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2 flex-wrap">
          {title ?? "Your progress"}
          {journey.packageName && <span className="text-sm font-normal text-muted-foreground">{journey.packageName}</span>}
          <Badge variant="outline" className="ml-auto">{journey.audience === "TEEN" ? "Teen" : "Adult"}</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div>
          <p className="font-medium" data-testid={`text-journey-summary-${journey.enrollmentId}`}>{journey.summary}</p>
          {now?.detail && <p className="text-sm text-muted-foreground">{now.detail}</p>}
          <div className="mt-2 h-1.5 rounded-full bg-muted overflow-hidden" aria-hidden>
            <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
          </div>
        </div>
        {now?.href && !onOverride && (
          <Link href={now.href}>
            <Button size="sm" data-testid={`button-journey-action-${journey.enrollmentId}`}>{now.action ?? now.label}</Button>
          </Link>
        )}
        {!compact && (
          <ol className="space-y-1.5">
            {journey.steps.map((s, i) => (
              <li key={s.key} className="text-sm" data-testid={`journey-step-${journey.enrollmentId}-${s.key}`}>
                <div className="flex items-center gap-2 flex-wrap">
                  <StepIcon status={s.status} />
                  <span className={s.status === "next" ? "text-muted-foreground" : s.status === "now" ? "font-medium" : ""}>
                    {i + 1}. {s.label}
                  </span>
                  {(s.override || s.overridden) && <Badge variant="secondary" className="text-xs">Set by office</Badge>}
                  {onOverride && s.detail && <span className="text-xs text-muted-foreground">{s.detail}</span>}
                  {onOverride && editing !== s.key && (
                    <Button variant="ghost" size="sm" className="h-6 px-2 ml-auto text-xs" onClick={() => { setEditing(s.key); setNote(""); }}
                      data-testid={`button-journey-override-${s.key}`}>
                      Change
                    </Button>
                  )}
                </div>
                {onOverride && editing === s.key && (
                  <div className="mt-1 ml-6 flex items-center gap-2 flex-wrap">
                    <Input className="h-8 max-w-xs" placeholder="Why (required)" value={note} onChange={(e) => setNote(e.target.value)}
                      data-testid={`input-journey-note-${s.key}`} />
                    <Button size="sm" variant="outline" disabled={!note.trim()} onClick={() => { onOverride(s.key, true, note); setEditing(null); }}>Mark done</Button>
                    <Button size="sm" variant="outline" disabled={!note.trim()} onClick={() => { onOverride(s.key, false, note); setEditing(null); }}>Mark not done</Button>
                    {s.override && <Button size="sm" variant="ghost" onClick={() => { onOverride(s.key, null, ""); setEditing(null); }}>Use the records</Button>}
                    <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
