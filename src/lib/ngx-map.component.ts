import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Inject,
  Input,
  OnDestroy,
  PLATFORM_ID,
  QueryList,
  signal,
  ViewChild,
  ViewChildren,
} from "@angular/core";
import {CommonModule, isPlatformBrowser} from "@angular/common";
import {DomSanitizer, SafeHtml} from "@angular/platform-browser";
import {Dot} from "./ngx-map.types";

@Component({
  selector: "om-map",
  standalone: true,
  imports: [CommonModule],
  templateUrl: "./ngx-map.component.html",
  styleUrl: "./ngx-map.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NgxMapComponent implements AfterViewInit, OnDestroy {
  @ViewChild("OmMap", {static: true})
  container!: ElementRef<HTMLDivElement>;

  @ViewChildren("animatedPath") animatedPaths!: QueryList<
    ElementRef<SVGPathElement>
  >;

  @ViewChildren("animatedPathAnimation") animations!: QueryList<
    ElementRef<SVGAnimationElement>
  >;

  @Input()
  precomputedMap?: object | string;

  @Input()
  styleClass: string | undefined;

  @Input("dots")
  set updateDots(dots: Dot[]) {
    dots = dots.map((dot, index) => {
      dot.animationStart = `${this.getRandomDelay()}; omMapPathAnimation${index}.end+${this.getRandomDelay()}`;
      return dot;
    });

    this.dots.set(dots);
  }

  dots = signal<Dot[]>([]);

  @Input()
  lineColor: string = "#0ea5e9";

  @Input("backgroundColor")
  set updateBackgroundColor(color: string) {
    this.backgroundColor = color;
    this.generateSvgMapDebounced();
  }

  backgroundColor?: string;

  @Input("mapColor")
  set updateMapColor(color: string) {
    this.mapColor = color;
    this.generateSvgMapDebounced();
  }

  mapColor: string = "rgba(0,0,0,0.40)";

  @Input("mapDotsShape")
  set updateMapDotsShape(shape: "circle" | "hexagon") {
    this.mapDotsShape = shape;
    this.generateSvgMapDebounced();
  }

  mapDotsShape: "circle" | "hexagon" = "circle";

  @Input("mapDotsRadius")
  set updateMapDotsRadius(radius: number) {
    this.mapDotsRadius = radius;
    this.generateSvgMapDebounced();
  }

  mapDotsRadius = 0.22;

  @Input()
  animated: boolean = false;

  svgMap = signal<SafeHtml>('');

  private pathLengths: Map<number, number> = new Map();

  private intersectionObserver?: IntersectionObserver;
  private hasInitializedObserver = false;
  isInView = signal(false);
  private debounceTimer?: number;
  private worker?: Worker;
  private generation = 0;

  constructor(
    @Inject(PLATFORM_ID) private platformId: object,
    private readonly sanitizer: DomSanitizer,
  ) {
  }

  ngAfterViewInit(): void {
    if (isPlatformBrowser(this.platformId) && !this.hasInitializedObserver) {
      this.hasInitializedObserver = true;
      this.intersectionObserver = new IntersectionObserver(([entry]) => {
        const wasInView = this.isInView();
        this.isInView.set(entry.isIntersecting);

        if (this.isInView() && !wasInView) {
          this.triggerAnimations();
        }
      });
      this.intersectionObserver.observe(this.container.nativeElement);
    }

    this.generateSvgMapDebounced();
  }

  ngOnDestroy(): void {
    this.intersectionObserver?.disconnect();
    clearTimeout(this.debounceTimer);
    this.worker?.terminate();
    this.generation++;
  }

  projectPoint(lat: number, lng: number) {
    const x = (lng + 180) * (800 / 360);
    const y = (90 - lat) * (400 / 180);
    return {x, y};
  }

  createCurvedPath(
    start: { x: number; y: number },
    end: { x: number; y: number },
  ) {
    const midX = (start.x + end.x) / 2;
    const midY = Math.min(start.y, end.y) - 50;
    return `M ${start.x} ${start.y} Q ${midX} ${midY} ${end.x} ${end.y}`;
  }

  getPathLength(index: number): number {
    if (!this.pathLengths.has(index)) {
      const pathElement = this.animatedPaths?.toArray()[index]?.nativeElement;
      if (pathElement) {
        this.pathLengths.set(index, pathElement.getTotalLength());
      }
    }
    return this.pathLengths.get(index)!;
  }

  getRandomDelay(): string {
    return `${((Math.random() + 1) * 2).toFixed(2)}s`;
  }

  private async generateSvgMapDebounced() {
    if (!isPlatformBrowser(this.platformId)) return;
    const generation = ++this.generation;
    clearTimeout(this.debounceTimer);
    this.worker?.terminate();
    this.worker = undefined;

    if (this.precomputedMap) {
      const DottedMap = (await import('./dotted-map-wrapper')).default;
      if (generation !== this.generation) return;
      const mapConfig = {
        map:
          typeof this.precomputedMap === 'string'
            ? JSON.parse(this.precomputedMap)
            : this.precomputedMap,
        height: 100, grid: "diagonal",
      };

      const map = new DottedMap(mapConfig);
      const rawSvg = map.getSVG({
        radius: this.mapDotsRadius,
        color: this.mapColor,
        shape: this.mapDotsShape,
        backgroundColor: this.backgroundColor,
      });

      this.svgMap.set(this.sanitizer.bypassSecurityTrustHtml(rawSvg));
      return;
    }

    this.debounceTimer = window.setTimeout(() => this.generateSvgMap(generation), 250);
  }

  private generateSvgMap(generation: number) {
    const options = {
      radius: this.mapDotsRadius,
      color: this.mapColor,
      shape: this.mapDotsShape,
      backgroundColor: this.backgroundColor,
    };
    // Application builders can leave worker URLs in published libraries unresolved.
    const renderLocally = async () => {
      const {default: imported} = await import('dotted-map');
      if (generation !== this.generation) return;
      const DottedMap = (imported as any).default || imported;
      const map = new DottedMap({height: 100, grid: 'diagonal'});
      this.svgMap.set(this.sanitizer.bypassSecurityTrustHtml(map.getSVG(options)));
    };
    if (typeof Worker === 'undefined') return void renderLocally();

    try {
      const worker = new Worker(new URL('./map-generator.worker', import.meta.url), {type: 'module'});
      this.worker = worker;
      worker.onmessage = ({data}) => {
        worker.terminate();
        if (generation === this.generation) this.svgMap.set(this.sanitizer.bypassSecurityTrustHtml(data));
      };
      worker.onerror = event => {
        event.preventDefault();
        worker.terminate();
        void renderLocally();
      };
      worker.postMessage({options});
    } catch {
      this.worker?.terminate();
      void renderLocally();
    }
  }

  private triggerAnimations(): void {
    this.animations.forEach((animation, index) => {
      const element = animation.nativeElement;

      element.setAttribute("fill", "remove");
      setTimeout(() => {
        element.setAttribute("fill", "freeze");
        element.beginElement();
      }, index * 500);
    });
  }
}
