"use client";

import { ActionButton } from "../../action";
import Link from "next/link";

import { ArrowLeft, ArrowRight, CheckCircle2, Loader2, Send, Upload } from "lucide-react";
import { FormEvent, useEffect, useRef, useState } from "react";

const maximumSourceBytes = 8 * 1024 * 1024;
const maximumPreparedBytes = 1_500_000;
const supportedPosterTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

function loadPoster(file: File) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(file);
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("We could not read that flyer. Choose a JPG, PNG or WebP image."));
    };
    image.src = url;
  });
}

function encodeCanvas(canvas: HTMLCanvasElement, type: "image/webp" | "image/jpeg", quality: number) {
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
}

async function canvasBlob(canvas: HTMLCanvasElement, quality: number) {
  const webp = await encodeCanvas(canvas, "image/webp", quality);
  if (webp?.type === "image/webp") return webp;
  return encodeCanvas(canvas, "image/jpeg", quality);
}

async function preparePoster(file: File) {
  if (file.size > maximumSourceBytes) throw new Error("Choose a flyer under 8 MB.");
  if (!supportedPosterTypes.has(file.type)) throw new Error("Choose a JPG, PNG or WebP flyer.");
  if (file.size <= maximumPreparedBytes) return file;

  const image = await loadPoster(file);
  let maximumEdge = 1800;
  let quality = 0.84;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const scale = Math.min(1, maximumEdge / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser could not prepare the flyer. Try another image.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    const prepared = await canvasBlob(canvas, quality);
    if (prepared && prepared.size <= maximumPreparedBytes) {
      const name = file.name.replace(/\.[^.]+$/u, "") || "event-flyer";
      const extension = prepared.type === "image/webp" ? "webp" : "jpg";
      return new File([prepared], `${name}.${extension}`, { type: prepared.type, lastModified: Date.now() });
    }
    maximumEdge = Math.round(maximumEdge * 0.82);
    quality = Math.max(0.6, quality - 0.06);
  }

  throw new Error("That flyer stays too large after preparation. Choose a simpler or smaller image.");
}

type SubmissionRecap = {
  title: string;
  organizer: string;
  date: string;
  venue: string;
  price: string;
  capacity: string;
};

function summarize(form: FormData): SubmissionRecap {
  const value = (name: string) => String(form.get(name) ?? "").trim();
  const start = new Date(`${value("startsAt")}Z`);
  const announce = value("listingMode") === "announce";
  return {
    title: value("title"),
    organizer: value("organizerName"),
    date: Number.isFinite(start.getTime()) ? new Intl.DateTimeFormat("en-GH", {
      dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Accra",
    }).format(start) : value("startsAt"),
    venue: [value("venueName"), value("area")].filter(Boolean).join(", "),
    price: announce ? "Announce only" : Number(value("priceFrom")) === 0 ? "Free" : `From GH₵${value("priceFrom")}`,
    capacity: announce ? "Set later" : `${value("capacity")} guests`,
  };
}

function RecapFacts({ recap }: { recap: SubmissionRecap }) {
  return <dl className="submission-recap">
    {([["Organiser", recap.organizer], ["When (Accra time)", recap.date], ["Where", recap.venue], ["Tickets", recap.price], ["Capacity", recap.capacity]] as const).map(([label, value]) =>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>;
}

export default function PartySubmissionForm({ contactName, contactEmail, publicBoxOffice = false }: {
  contactName?: string; contactEmail?: string; publicBoxOffice?: boolean;
} = {}) {
  const [state, setState] = useState<"idle" | "preparing" | "sending" | "done" | "error">("idle");
  const [message, setMessage] = useState("");
  const [step, setStep] = useState(0);
  const [listingMode, setListingMode] = useState("tickets");
  const [posterName, setPosterName] = useState("");
  const [posterUrl, setPosterUrl] = useState("");
  const [recap, setRecap] = useState<SubmissionRecap | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const steps = ["The people", "The party", "The flyer"];
  const busy = state === "preparing" || state === "sending";
  const finalStep = publicBoxOffice ? 3 : 2;
  const reviewing = publicBoxOffice && step === finalStep;
  useEffect(() => () => { if (posterUrl) URL.revokeObjectURL(posterUrl); }, [posterUrl]);
  useEffect(() => {
    if (state === "done" && publicBoxOffice) headingRef.current?.focus();
  }, [state, publicBoxOffice]);

  function moveTo(next: number) {
    setStep(next);
    setMessage("");
    if (publicBoxOffice && state === "error") setState("idle");
    requestAnimationFrame(() => headingRef.current?.focus());
  }

  function validateStep(index: number) {
    const fields = formRef.current?.querySelectorAll<HTMLInputElement>(`[data-step="${index}"] input, [data-step="${index}"] select, [data-step="${index}"] textarea`);
    for (const field of fields ?? []) {
      if (!field.checkValidity()) {
        if (index !== step) {
          setStep(index);
          requestAnimationFrame(() => field.reportValidity());
        } else field.reportValidity();
        return false;
      }
    }
    return true;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (step < finalStep) {
      if (!validateStep(step)) return;
      if (publicBoxOffice && step === 2) {
        const draft = new FormData(event.currentTarget);
        const poster = draft.get("poster");
        if (!(poster instanceof File) || !supportedPosterTypes.has(poster.type) || poster.size > maximumSourceBytes) {
          setState("error");
          setMessage("Choose a JPG, PNG or WebP flyer under 8 MB.");
          return;
        }
        setRecap(summarize(draft));
      }
      moveTo(step + 1);
      return;
    }
    for (let index = 0; index <= finalStep; index++) if (!validateStep(index)) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setState("preparing");
    setMessage("");
    try {
      const poster = form.get("poster");
      if (!(poster instanceof File) || poster.size === 0) throw new Error("Add a flyer or key visual before submitting.");
      form.set("poster", await preparePoster(poster));
      setState("sending");

      const response = await fetch("/api/submissions", { method: "POST", body: form });
      const result = await response.json().catch(() => ({ error: "The upload did not finish. Please try again." })) as { error?: string; reference?: string };
      if (!response.ok) throw new Error(result.error ?? "The submission refused to behave. Try again.");

      setState("done");
      setMessage(result.reference ?? "Submitted");
      formElement.reset();
    } catch (error) {
      setState("error");
      setMessage(error instanceof Error ? error.message : "The submission refused to behave. Try again.");
    }
  }

  function startAgain() {
    setState("idle"); setStep(0); setListingMode("tickets"); setMessage(""); setPosterName(""); setPosterUrl(""); setRecap(null);
    if (publicBoxOffice) requestAnimationFrame(() => headingRef.current?.focus());
  }

  const publicIntro = (title: string, description: string) => (
    <header className="submission-box-office__intro">
      <p className="night-kicker">For organisers</p>
      <h1 ref={headingRef} tabIndex={-1}>{title}</h1>
      <p>{description}</p>
    </header>
  );

  if (state === "done") {
    if (publicBoxOffice && recap) return (
      <div className="submission-receipt">
        {publicIntro("Your night is under review", "Your event won’t appear on The Drop until it’s approved.")}
        <section className="submission-success submission-success--box-office" aria-labelledby="submission-confirmation">
          <p className="submission-status"><CheckCircle2 size={18} aria-hidden="true" /> Pending review</p>
          <h2 id="submission-confirmation">{recap.title}</h2>
          <RecapFacts recap={recap} />
          <p>Reference <b>{message}</b>. We’ll get in touch after reviewing your plan.</p>
          <div className="submission-receipt__actions">
            <Link href="/organizer/workspace">See event operations</Link>
            <button type="button" onClick={startAgain}>Submit another event</button>
          </div>
        </section>
      </div>
    );
    return (
      <section className="submission-success">
        <CheckCircle2 size={37} />
        <p className="night-kicker"><span /> Safely in the queue</p>
        <h2>Your party has entered the group chat.</h2>
        <p>Reference <b>{message}</b>. We’ll check the plan, venue and ticket details, then get back to you. Your event goes live after approval.</p>
        <button type="button" onClick={startAgain}>Submit another party</button>
      </section>
    );
  }

  const consent = <label className="submission-consent submission-consent--check"><input name="acceptedPolicies" value="yes" type="checkbox" required /><span>I accept the <a href="/terms#organizer" target="_blank">organiser agreement</a> and <a href="/privacy" target="_blank">privacy notice</a>. Submitting does not guarantee placement; the organiser remains responsible for accurate event, venue and refund information.</span></label>;

  const stepContent = <>
      {!reviewing && <header className="submission-form-heading">
        {!publicBoxOffice && <p>Step {step + 1} of 3</p>}
        <h2 ref={publicBoxOffice ? undefined : headingRef} tabIndex={publicBoxOffice ? undefined : -1}>{steps[step]}</h2>
        <p>{["Who’s making this happen?", "Give us the details worth clearing the calendar for.", publicBoxOffice ? "Add the artwork guests will see." : "One last look, then send it our way."][step]}</p>
      </header>}
      <input className="submission-honeypot" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" />
      <section data-step="0" hidden={step !== 0}>
        <div className="submission-fields">
          <label>Organiser or collective<input name="organizerName" required maxLength={120} autoComplete="organization" placeholder="Nightlife Accra" /></label>
          <label>Your name<input name="contactName" defaultValue={contactName} autoComplete="name" required maxLength={120} placeholder="Nana Mensah" /></label>
          <label>Email<input name="contactEmail" defaultValue={contactEmail} readOnly={Boolean(contactEmail)} autoComplete="email" type="email" required maxLength={180} placeholder="nana@example.com" /></label>
          <label>Phone / WhatsApp<input name="contactPhone" autoComplete="tel" type="tel" required maxLength={40} placeholder="+233 24 000 0000" /></label>
          <label className="wide">Social page <span>optional</span><input name="socialUrl" type="url" placeholder="https://instagram.com/..." /></label>
        </div>
      </section>

      <section data-step="1" hidden={step !== 1}>
        <div className="submission-fields">
          <label className="wide">Party name<input name="title" required maxLength={120} placeholder="A name people will remember tomorrow" /></label>
          <label className="wide">The concept<textarea name="concept" required minLength={80} maxLength={1800} placeholder="What makes this worth dressing up and leaving the house for?" /></label>
          <label>Venue<input name="venueName" required maxLength={160} placeholder="The venue name" /></label>
          <label>Exact venue map link<input name="venueMapUrl" type="url" required maxLength={500} placeholder="https://maps.google.com/..." /></label>
          <label>Area<input name="area" required maxLength={80} placeholder="Osu, Labone, Cantonments…" /></label>
          <label>Starts<input name="startsAt" type="datetime-local" required /></label>
          <label>Ends <span aria-hidden="true">optional</span><input name="endsAt" aria-label="Ends" type="datetime-local" /></label>
          <label>Mood<select name="vibe" required defaultValue=""><option value="" disabled>Choose honestly</option><option>Late night</option><option>Day party</option><option>Alté</option><option>Amapiano</option></select></label>
          <label>Age restriction<select name="ageRestriction" required defaultValue="18+"><option>18+</option><option>21+</option><option>25+</option></select></label>
          <label className="wide">Listing type<select name="listingMode" value={listingMode} onChange={event => setListingMode(event.target.value)}><option value="tickets">List with tickets</option><option value="announce">Announce only</option></select></label>
          {listingMode === "announce" ? <p className="wide">Guests can see the event. Add prices and capacity when you’re ready to sell.</p> : <>
          <label>Expected capacity<input name="capacity" type="number" min="20" max="20000" required placeholder="500" /></label>
          <label>Tickets from (GH₵)<input name="priceFrom" type="number" min="0" max="100000" step="0.01" required placeholder="120" /></label></>}
          <label className="wide">DJs / hosts / line-up<textarea name="lineup" required maxLength={1000} placeholder="Confirmed names first. Optimism is not a booking." /></label>
        </div>
      </section>

      <section data-step="2" hidden={step !== 2}>
        <label className="poster-upload"><Upload size={20} /><span><b>{posterName || "Choose your flyer"}</b><small>JPG, PNG or WebP · up to 8 MB · prepared automatically</small></span><input name="poster" aria-label="Upload the poster or key visual" onChange={(event) => {
          const file = event.target.files?.[0] ?? null;
          setPosterName(file?.name ?? "");
          if (publicBoxOffice) setPosterUrl(file && supportedPosterTypes.has(file.type) && file.size <= maximumSourceBytes
            ? URL.createObjectURL(file) : "");
        }} type="file" accept="image/jpeg,image/png,image/webp" required /></label>
        {publicBoxOffice && posterUrl && <figure className="submission-review__poster submission-review__poster--chosen">
          {/* eslint-disable-next-line @next/next/no-img-element -- browser-local flyer draft */}
          <img src={posterUrl} alt="Selected event flyer" />
          <figcaption>{posterName}</figcaption>
        </figure>}
        {!publicBoxOffice && consent}
      </section>

      {publicBoxOffice && <section data-step="3" className="submission-review" hidden={!reviewing}>
        {recap && <div className="submission-review__grid">
          <div><h2>{recap.title}</h2><RecapFacts recap={recap} /></div>
          {posterUrl && <figure className="submission-review__poster">
            {/* eslint-disable-next-line @next/next/no-img-element -- browser-local flyer draft */}
            <img src={posterUrl} alt="Your event flyer" />
            <figcaption>{posterName}</figcaption>
          </figure>}
        </div>}
        {consent}
      </section>}

      <div className="submission-submit">
        {step > 0 ? <button className="submission-back" type="button" disabled={busy} onClick={() => moveTo(step - 1)}><ArrowLeft size={16} /> Back</button> : <p>Your event goes live after approval.</p>}
        <ActionButton type="submit" disabled={state === "preparing" || state === "sending"} aria-busy={state === "preparing" || state === "sending"} icon={state === "preparing" || state === "sending" ? <Loader2 className="spin" size={17} /> : step < finalStep ? <ArrowRight size={17} /> : <Send size={17} />}>{state === "preparing" ? "Preparing the flyer…" : state === "sending" ? "Sending to the queue…" : step === 2 && publicBoxOffice ? "Review your event" : step < finalStep ? "Continue" : "Submit for review"}</ActionButton>
      </div>
      {state === "error" && <p className="submission-error" role="alert">{message}</p>}
    </>;

  return (
    <form ref={formRef} className={publicBoxOffice ? "submission-form submission-form--box-office" : "submission-form"} onSubmit={submit} noValidate>
      {publicBoxOffice && publicIntro(
        ["List your event", "Tell us about the night", "Add the flyer", "Review your event"][step],
        ["Bring the plan. We’ll help with tickets, the guest list and getting everyone through the door.",
         "The details guests need before they clear their calendars.",
         "See your artwork before you send the plan.",
         "Check the details and artwork guests would see."][step],
      )}
      <nav className="submission-progress" aria-label="Submission steps">{steps.map((label, index) => <button key={label} type="button" aria-current={Math.min(step, 2) === index ? "step" : undefined} disabled={busy || index > step} onClick={() => moveTo(index)}><span>{index < Math.min(step, 2) ? <CheckCircle2 size={17} /> : `0${index + 1}`}</span>{label}</button>)}</nav>
      {publicBoxOffice ? <div className="submission-panel">{stepContent}</div> : stepContent}
    </form>
  );
}
