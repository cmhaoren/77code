import { AI_MASCOTS } from "./aiMascots";

export function DraftHeroMascots() {
  return (
    <div
      data-draft-hero-mascots="true"
      className="mx-auto mb-4 grid w-full max-w-[18.5rem] select-none grid-cols-4 gap-x-2 gap-y-2 sm:max-w-[31rem] sm:grid-cols-6 sm:gap-x-2.5 sm:gap-y-2.5 md:max-w-[33rem] [@media(max-height:38rem)]:hidden [@media(max-height:46rem)]:mb-3 [@media(max-height:46rem)]:sm:max-w-[26rem]"
    >
      {AI_MASCOTS.map((mascot) => (
        <div key={mascot.id} className="group flex min-w-0 flex-col items-center">
          <div className="w-full overflow-hidden rounded-xl bg-muted/40 shadow-xs ring-1 ring-border/70 transition-transform duration-150 ease-out group-hover:-translate-y-1 group-hover:shadow-md group-hover:ring-border">
            <img
              src={mascot.src}
              alt={mascot.name}
              width={360}
              height={480}
              loading="eager"
              decoding="async"
              draggable={false}
              className="block aspect-[3/4] w-full object-cover object-top"
            />
          </div>
          <span className="mt-1 block max-w-full truncate text-center font-medium text-2xs text-muted-foreground/85 leading-none transition-colors group-hover:text-foreground">
            {mascot.name}
          </span>
        </div>
      ))}
    </div>
  );
}
