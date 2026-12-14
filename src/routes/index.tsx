import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { queryOptions, useSuspenseQuery, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Sparkles,
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Flame,
  GraduationCap,
  BarChart3,
} from "lucide-react";
import { getStudentOverview, generateDailyBriefing } from "@/lib/memorytwin.functions";
import { getCourseTree } from "@/lib/course.functions";
import { getPersonalityContext } from "@/lib/personality.functions";
import { logRecEvent } from "@/lib/rec-log";
import { getReviewQueue } from "@/lib/review.functions";
import { BrainVisualization } from "@/components/BrainVisualization";
import { RetentionChart } from "@/components/RetentionChart";
import { StudyPlan } from "@/components/StudyPlan";
import { AccountMenu } from "@/components/AccountMenu";
import { Onboarding, openOnboarding } from "@/components/Onboarding";
import { nextActionFor } from "@/lib/stage";
import { DemoBanner } from "@/components/DemoBanner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { REVIEW_BATCH, daysAway, homeMessage } from "@/lib/today";
import { sessionQuery } from "@/lib/session-query";

const overviewQuery = queryOptions({
  queryKey: ["overview"],
  queryFn: () => getStudentOverview(),
  staleTime: 0,
});

const courseQuery = queryOptions({
  queryKey: ["course-tree"],
  queryFn: () => getCourseTree(),
  staleTime: 0,
});

const personalityQuery = queryOptions({
  queryKey: ["personality"],
  queryFn: () => getPersonalityContext(),
  staleTime: 0,
});

const reviewSummaryQuery = queryOptions({
  queryKey: ["review-queue"],
  queryFn: () => getReviewQueue(),
  staleTime: 0,
});

export const Route = createFileRoute("/")({
  ssr: false,
  loader: ({ context }) => {
    context.queryClient.ensureQueryData(sessionQuery);
    context.queryClient.ensureQueryData(overviewQuery);
    context.queryClient.ensureQueryData(courseQuery);
    context.queryClient.ensureQueryData(personalityQuery);
    context.queryClient.ensureQueryData(reviewSummaryQuery);
  },
  component: Dashboard,
  errorComponent: ErrBoundary,
  notFoundComponent: () => <div className="p-10">Not found</div>,
});

function ErrBoundary({ error }: { error: Error }) {
  return <div className="p-10 text-sm text-destructive">Something went wrong: {error.message}</div>;
}

function Dashboard() {
  const navigate = useNavigate();
  const { data } = useSuspenseQuery(overviewQuery);
  const { data: subjects } = useSuspenseQuery(courseQuery);
  const { data: personality } = useQuery(personalityQuery);
  const { data: review, isPending: reviewPending } = useQuery(reviewSummaryQuery);
  const { data: session } = useQuery(sessionQuery);
  useEffect(() => {
    if (session?.needsPlacement) navigate({ to: "/placement", replace: true });
  }, [session?.needsPlacement, navigate]);
  const briefingFn = useServerFn(generateDailyBriefing);
  const [today, setToday] = useState<string>("");
  const [greet, setGreet] = useState<string>("hi");
  const [tour, setTour] = useState<{ step: number; cycle: number } | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  // Tour steps 1–4 point at things inside the details.
  const showDetails = detailsOpen || (tour !== null && tour.step > 0);
  const briefingQ = useQuery({
    queryKey: ["briefing"],
    queryFn: () => briefingFn(),
    staleTime: 60_000,
    enabled: showDetails,
  });
  const brainRef = useRef<HTMLElement>(null);
  const planRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tour === null) return;
    if (tour.step === 0) {
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const target = tour.step === 4 ? planRef : brainRef;
    target.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [tour?.step]);
  useEffect(() => {
    setToday(new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" }));
    const h = new Date().getHours();
    setGreet(h < 5 ? "night" : h < 12 ? "morning" : h < 18 ? "afternoon" : "evening");
  }, []);
  useEffect(() => {
    const handler = (e: Event) => {
      const ev = e as CustomEvent<{ step: number; cycle: number }>;
      setTour(ev.detail.step < 0 ? null : ev.detail);
    };
    window.addEventListener("memorytwin:tour-step", handler);
    return () => window.removeEventListener("memorytwin:tour-step", handler);
  }, []);

  const allTopics = subjects.flatMap((s) => s.chapters.flatMap((c) => c.topics));

  // Pick the single best next activity: learn > practice > apply > master.
  // Topics due for review are left out: the review button already covers them.
  // Within each stage, use the same lane ranking logic as StudyPlan.
  const nextTopic = useMemo(() => {
    const nowTs = Date.now();
    const readyByTopic = new Map<string, boolean>();
    for (const s of subjects) {
      for (const ch of s.chapters) {
        const sorted = [...ch.topics].sort((a, b) => a.sort_order - b.sort_order);
        let ready = true;
        for (const t of sorted) {
          readyByTopic.set(t.id, ready);
          if (t.stage === "learn") ready = false;
        }
      }
    }
    const scored = allTopics
      .filter((t) => t.stage !== "review")
      .map((t) => {
        const last = t.last_reviewed_at ? new Date(t.last_reviewed_at).getTime() : null;
        const days = last ? Math.max(0, (nowTs - last) / 86_400_000) : 0;
        const R = last ? Math.exp(-days / Math.max(0.1, t.stability)) : 0.5;
        const prereqReady = readyByTopic.get(t.id) ?? true;
        let urgency = 0;
        switch (t.stage) {
          case "learn":
            urgency = 800 + (prereqReady ? 50 : 0) - t.sort_order;
            break;
          case "practice":
            urgency = 600 + (1 - t.mastery) * 100;
            break;
          case "apply":
            urgency = 400 + t.mastery * 100;
            break;
          case "master":
            urgency = 200 + R * 100;
            break;
        }
        return { topic: t, R, prereqReady, urgency };
      });
    scored.sort((a, b) => b.urgency - a.urgency);
    return scored[0]?.topic ?? null;
  }, [allTopics, subjects]);
  const nextAction = nextTopic ? nextActionFor(nextTopic.stage, nextTopic.id) : null;

  const due = review?.due ?? [];
  const reviewCount = Math.min(due.length, REVIEW_BATCH);
  const streak = review?.streak;
  const message = homeMessage({
    due: due.length,
    away: daysAway({
      lastReviewedAt: data.concepts.map((c) => c.state.last_reviewed_at),
      anyLessonViewed: allTopics.some((t) => t.has_viewed_lesson),
      currentStreak: streak?.current_streak ?? 0,
    }),
  });
  const masteredCount = allTopics.filter(
    (t) => t.stage === "master" || t.stage === "review",
  ).length;
  const studied = data.concepts.filter((c) => c.state.last_reviewed_at !== null);

  // Translate the current tour step into concrete UI targets.
  const tourTargets = (() => {
    if (!tour)
      return {
        nodeId: null as string | null,
        lane: null as "learn" | "practice" | "apply" | "review" | null,
        cta: false,
      };
    const byMastery = [...data.concepts].sort(
      (a, b) => b.state.mastery_probability - a.state.mastery_probability,
    );
    const consolidated = byMastery.find((c) => c.state.mastery_probability >= 0.8) ?? byMastery[0];
    const building =
      byMastery.find(
        (c) => c.state.mastery_probability >= 0.4 && c.state.mastery_probability < 0.8,
      ) ?? byMastery[Math.floor(byMastery.length / 2)];
    const fading =
      data.concepts.find((c) => c.id === due[0]?.concept_id) ?? byMastery[byMastery.length - 1];
    switch (tour.step) {
      case 0:
        return { nodeId: null, lane: null, cta: true };
      case 1:
        return { nodeId: consolidated?.id ?? null, lane: null, cta: false };
      case 2: {
        const rotation = [consolidated?.id, building?.id, fading?.id].filter(Boolean) as string[];
        return { nodeId: rotation[tour.cycle % rotation.length] ?? null, lane: null, cta: false };
      }
      case 3:
        return { nodeId: fading?.id ?? null, lane: null, cta: false };
      case 4: {
        const lanes = ["learn", "practice", "apply", "review"] as const;
        return { nodeId: null, lane: lanes[tour.cycle % 4], cta: false };
      }
      default:
        return { nodeId: null, lane: null, cta: false };
    }
  })();

  const startClass =
    "group flex w-full items-center justify-between gap-4 border border-border bg-primary px-6 py-6 text-left text-primary-foreground transition hover:bg-foreground " +
    (tourTargets.cta
      ? "ring-4 ring-primary/30 ring-offset-2 ring-offset-secondary animate-pulse"
      : "");
  const startBody = (sub: string) => (
    <>
      <span>
        <span className="block font-serif text-2xl font-semibold sm:text-3xl">
          {streak && streak.reviews_today > 0 ? "Keep going" : "Start today's 10 minutes"}
        </span>
        <span className="mt-1.5 block text-sm text-primary-foreground/80">{sub}</span>
      </span>
      <ArrowRight className="h-6 w-6 shrink-0 transition group-hover:translate-x-1" />
    </>
  );

  return (
    <div className="min-h-screen bg-secondary/60">
      <header className="border-b border-border bg-background/80 backdrop-blur">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-4 sm:px-8">
          <span className="font-serif text-lg font-bold tracking-tight">MemoryTwin</span>
          <nav className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs font-medium uppercase tracking-widest text-muted-foreground">
            <Link to="/course" className="inline-flex items-center gap-1.5 hover:text-primary">
              <BookOpen className="h-3.5 w-3.5" /> Course
            </Link>
            <Link to="/review" className="inline-flex items-center gap-1.5 hover:text-primary">
              <Flame className="h-3.5 w-3.5" /> Review
            </Link>
            <Link to="/planner" className="inline-flex items-center gap-1.5 hover:text-primary">
              <GraduationCap className="h-3.5 w-3.5" /> Planner
            </Link>
            <Link to="/report" className="inline-flex items-center gap-1.5 hover:text-primary">
              <BarChart3 className="h-3.5 w-3.5" /> Report
            </Link>
            <DropdownMenu>
              <DropdownMenuTrigger className="inline-flex items-center gap-1 uppercase tracking-widest hover:text-primary">
                More <ChevronDown className="h-3.5 w-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem asChild>
                  <Link to="/history">Activity</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to="/timeline">Timeline</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to="/classes">Classes</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to="/engine">Engine</Link>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={openOnboarding}>Tour</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <AccountMenu fallbackName={data.student.name} />
          </nav>
        </div>
      </header>

      <Onboarding />

      <main className="mx-auto max-w-[1400px] p-4 sm:p-6">
        <div className="mx-auto max-w-2xl space-y-5 py-4 sm:py-10">
          <DemoBanner />
          <div>
            {today && <div className="ink-caps text-muted-foreground">{today}</div>}
            <h1 className="mt-1.5 font-serif text-3xl font-bold leading-tight sm:text-4xl">
              {!reviewPending && message.welcomeBack ? "Welcome back" : `Good ${greet}`},{" "}
              {data.student.name.split(" ")[0]}.
            </h1>
            <p className="mt-2 text-base text-muted-foreground">
              {reviewPending ? "Getting today's plan ready…" : message.text}
            </p>
          </div>

          {reviewPending ? null : reviewCount > 0 ? (
            <Link to="/review" className={startClass}>
              {startBody(
                `${reviewCount} review question${reviewCount === 1 ? "" : "s"}` +
                  (reviewCount < REVIEW_BATCH && nextTopic ? `, then ${nextTopic.name}` : ""),
              )}
            </Link>
          ) : (
            nextTopic &&
            nextAction && (
              <Link
                to={nextAction.href as "/topic/$id"}
                params={{ id: nextTopic.id }}
                onClick={() => {
                  void logRecEvent({
                    concept_id: nextTopic.id,
                    kind: "click",
                    lane: nextTopic.stage as "learn" | "practice" | "apply" | "review",
                    explanation_mode: "characteristic",
                    persuasive_type: null,
                    profile_cluster: personality?.profile?.cluster ?? null,
                  }).catch(() => {});
                }}
                className={startClass}
              >
                {startBody(`${nextAction.label}: ${nextTopic.name}`)}
              </Link>
            )
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Flame className={"h-4 w-4 " + (streak?.current_streak ? "text-primary" : "")} />
              {streak?.current_streak
                ? `${streak.current_streak}-day streak`
                : "Start a streak today"}
            </span>
            <span>
              {masteredCount} of {allTopics.length} topics mastered
            </span>
          </div>

          {due.length > 0 && (
            <div>
              <div className="ink-caps mb-2 text-muted-foreground">Worth a refresh</div>
              <div className="divide-y divide-border border border-border bg-card">
                {due.slice(0, 3).map((d) => (
                  <Link
                    key={d.concept_id}
                    to="/topic/$id"
                    params={{ id: d.concept_id }}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm hover:bg-secondary/60"
                  >
                    <span className="truncate font-medium">{d.concept_name}</span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                  </Link>
                ))}
              </div>
            </div>
          )}

          <button
            onClick={() => setDetailsOpen(!showDetails)}
            aria-expanded={showDetails}
            className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-widest text-muted-foreground hover:text-primary"
          >
            {showDetails ? "Hide details" : "See details"}
            <ChevronDown className={"h-4 w-4 transition " + (showDetails ? "rotate-180" : "")} />
          </button>
        </div>

        {showDetails && (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
            <section
              ref={brainRef}
              className="relative h-[560px] overflow-hidden rounded-sm border border-border bg-card shadow-sm lg:sticky lg:top-4 lg:h-[calc(100vh-2rem)]"
            >
              <BrainVisualization concepts={data.concepts} activeId={tourTargets.nodeId} />
            </section>

            <section className="flex min-w-0 flex-col gap-4">
              {/* AI Briefing */}
              <div className="relative border-l-2 border-primary bg-card p-5">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-3.5 w-3.5 text-primary" />
                  <span className="ink-caps text-primary">Twin Briefing</span>
                </div>
                <p className="mt-3 text-sm italic leading-relaxed text-foreground">
                  “
                  {briefingQ.isLoading
                    ? "Reading your memory twin…"
                    : (briefingQ.data?.briefing ??
                      data.student.daily_briefing ??
                      "Let's build your first study session.")}
                  ”
                </p>
              </div>

              {/* Study plan lanes — compact */}
              <div ref={planRef}>
                <StudyPlan
                  subjects={subjects}
                  highlightLane={tourTargets.lane}
                  personality={personality ?? null}
                />
              </div>

              {/* Course quick nav */}
              <div className="border border-border bg-card">
                <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
                  <span className="ink-caps text-muted-foreground">Course</span>
                  <Link
                    to="/course"
                    className="inline-flex items-center gap-1 text-[11px] font-medium uppercase tracking-widest text-primary hover:underline"
                  >
                    Open <ChevronRight className="h-3 w-3" />
                  </Link>
                </div>
                <div className="divide-y divide-border">
                  {subjects
                    .flatMap((s) => s.chapters)
                    .map((ch) => (
                      <div key={ch.id} className="px-4 py-3">
                        <div className="flex items-baseline justify-between">
                          <span className="font-serif text-sm font-semibold">{ch.name}</span>
                          <span className="font-mono text-[10px] text-muted-foreground">
                            {Math.round(ch.progress * 100)}%
                          </span>
                        </div>
                        <div className="mt-1.5 h-[3px] w-full overflow-hidden bg-muted">
                          <div
                            className="h-full bg-primary"
                            style={{ width: `${Math.max(2, ch.progress * 100)}%` }}
                          />
                        </div>
                      </div>
                    ))}
                </div>
              </div>

              {/* Retention chart, tucked at the bottom */}
              {studied.length > 0 && (
                <div className="border border-border bg-card p-4">
                  <RetentionChart concepts={studied} />
                </div>
              )}

              <footer className="pb-6 pt-2 text-[10px] uppercase tracking-widest text-muted-foreground">
                Anonymous demo · responses reshape the twin in real time.
              </footer>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
