import { TestBed } from '@angular/core/testing';
import { ChangeDetectorRef } from '@angular/core';
import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render title', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('Shape Defect Recognition');
  });

  it('selects image counts at every dataset level', () => {
    const app = TestBed.createComponent(App).componentInstance;
    app.select('Assets');
    expect(app.scope.length).toBe(5000);
    app.select('Circle');
    expect(app.scope.length).toBe(1000);
    app.select('Circle/HighQuality');
    expect(app.scope.length).toBe(600);
    app.select('Circle/HighQuality/Clean');
    expect(app.scope.length).toBe(300);
    expect(app.scope.every((image) => image.imageClass === 'Clean')).toBe(true);
    app.select('Circle/HighQuality/Defective');
    expect(app.scope.length).toBe(300);
    expect(app.scope.every((image) => image.imageClass === 'Defective')).toBe(true);
  });

  it('requires both an input image and trained model to enable recognition', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    fixture.detectChanges();
    const button = () =>
      fixture.nativeElement.querySelector('.recognize-button') as HTMLButtonElement;
    expect(button().disabled).toBe(true);
    app.inputImage = {
      name: 'shape.png',
      width: 320,
      height: 180,
      size: 100,
      url: 'data:image/png;base64,',
    };
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();
    expect(button().disabled).toBe(true);
    app.trained = true;
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();
    expect(button().disabled).toBe(false);
    expect(fixture.nativeElement.querySelectorAll('.input-card').length).toBe(1);
    app.recognizing = true;
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();
    expect(button().disabled).toBe(true);
  });

  const result = (extra = {}) => ({
    grid: Array(400).fill(0),
    defects: [],
    score: 0.1,
    confidence: 0.9,
    classification: 'Clean',
    localizationStatus: 'not-needed' as const,
    elapsed: 3,
    referenceMethod: 'Opening and closing by reconstruction',
    referenceUrl: 'data:reference',
    differenceUrl: 'data:difference',
    ...extra,
  });
  const region = (index: number, cells: number[], x: number, y: number, intensity: number) => ({
    index,
    x,
    y,
    cell: cells[0],
    cells,
    row: Math.floor(cells[0] / 20) + 1,
    col: (cells[0] % 20) + 1,
    intensity,
    area: 20,
    anomalyScore: 0.8,
    contribution: 0.1,
    bounds: { x: x - 10, y: y - 10, width: 20, height: 20 },
    gridBounds: { rowStart: 1, rowEnd: 1, colStart: 1, colEnd: 1 },
  });

  it('shows a clean result without region controls while keeping its grid, reference and exports', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.inputImage = { name: 'shape.png', width: 400, height: 200, size: 100, url: 'data:input' };
    app.result = result();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.result-summary')?.textContent).toContain('Clean');
    expect(element.querySelector('.result-summary')?.textContent).toContain('90.0%');
    expect(element.querySelector('.defect-nav')).toBeNull();
    expect(element.querySelector('.defect-metrics')).toBeNull();
    expect(element.querySelectorAll('.region-outline').length).toBe(0);
    expect(element.querySelectorAll('.intensity-cell').length).toBe(400);
    expect((element.querySelector('.export-row button') as HTMLButtonElement).disabled).toBe(false);
  });

  it('switches the preview between input, reference and difference layers', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.inputImage = { name: 'shape.png', width: 400, height: 200, size: 100, url: 'data:input' };
    app.result = result();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const layer = () => element.querySelector('.region-preview image')?.getAttribute('href');
    expect(layer()).toBe('data:input');
    for (const [name, url] of [
      ['Reference', 'data:reference'],
      ['Difference', 'data:difference'],
    ]) {
      (
        Array.from(element.querySelectorAll('.view-switch button')).find(
          (button) => button.textContent?.trim() === name,
        ) as HTMLButtonElement
      ).click();
      fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
      fixture.detectChanges();
      expect(layer()).toBe(url);
    }
    expect(element.querySelector('.view-switch + .image-caption')?.getAttribute('title')).toBe(
      'Input − reference · amber brighter, cyan darker',
    );
  });

  it('updates region coordinates, average intensity and highlighted cells when navigating', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.inputImage = { name: 'shape.png', width: 400, height: 200, size: 100, url: '' };
    app.result = result({
      defects: [region(1, [62, 63], 40, 60, 0.25), region(2, [125], 200, 120, 0.5)],
      score: 0.95,
      confidence: 0.95,
      classification: 'Defective',
      localizationStatus: 'localized',
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.highlighted').length).toBe(2);
    app.navigate(1);
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();
    expect(app.location('x')).toBe(200);
    expect(app.location('y')).toBe(120);
    expect(fixture.nativeElement.querySelector('.defect-metrics').textContent).toContain('0.500');
    expect(fixture.nativeElement.querySelector('.defect-nav').textContent).toContain(
      'Defect 2 of 2',
    );
    expect(fixture.nativeElement.querySelectorAll('.highlighted').length).toBe(1);
  });

  it('combines several folders with Ctrl/⌘+click and counts overlaps once', () => {
    const app = TestBed.createComponent(App).componentInstance;
    const ctrl = new MouseEvent('click', { ctrlKey: true });
    app.select('Square');
    app.select('Triangle/Icons', ctrl);
    expect(app.scope.length).toBe(1400);
    app.select('Triangle', ctrl);
    expect(app.scope.length).toBe(2000);
    expect(app.scopeName).toBe('Square, Triangle');
    expect(app.included('Triangle/Icons')).toBe(true);
    expect(app.included('Triangle/Icons/Clean')).toBe(true);
    expect(app.included('Circle')).toBe(false);
    app.select('Triangle/HighQuality', ctrl);
    expect(app.scopeName).toBe('Square, Triangle');
    app.select('Square', ctrl);
    expect([...app.selected]).toEqual(['Triangle']);
    app.select('Triangle', ctrl);
    expect([...app.selected]).toEqual(['Triangle']);
    app.select('Assets', ctrl);
    expect([...app.selected]).toEqual(['Assets']);
    expect(app.included('Star/Icons')).toBe(true);
    app.select('Circle');
    expect(app.scope.length).toBe(1000);
    expect(app.included('Circle')).toBe(false);
  });

  it('rejects a single-class training scope without changing the dataset selection', async () => {
    const app = TestBed.createComponent(App).componentInstance;
    app.select('Circle/HighQuality/Clean');
    await app.train();
    expect(app.error).toContain('two Clean and two Defective');
    expect(app.training).toBe(false);
    expect(app.scope.length).toBe(300);
  });

  it('clearing removes only the selected folders and invalidates the model and previous results', () => {
    const app = TestBed.createComponent(App).componentInstance;
    app.trained = true;
    app.result = result();
    app.select('Square');
    app.select('Star/HighQuality/Clean', new MouseEvent('click', { ctrlKey: true }));
    app.clearDataset();
    expect(app.images.length).toBe(3700);
    expect(app.images.some((image) => image.shape === 'Square')).toBe(false);
    expect(app.trained).toBe(false);
    expect(app.result).toBeUndefined();
    expect(app.progress).toBe(0);
    app.select('Assets');
    app.clearDataset();
    expect(app.images.length).toBe(0);
  });

  it('rejects shape names that collide with the tree root or an existing shape', () => {
    const app = TestBed.createComponent(App).componentInstance;
    for (const name of ['Assets', ' assets ', 'circle', 'a/b', '  ']) {
      expect(app.validShape(name)).toBe(false);
    }
    expect(app.validShape('Ellipse')).toBe(true);
  });

  it('rejects epochs and learning rates outside their limits and accepts the boundaries', async () => {
    const app = TestBed.createComponent(App).componentInstance;
    app.select('Circle');
    const check = () =>
      (app as unknown as { trainingSettingsError(): string }).trainingSettingsError();
    for (const [epochs, rate] of [
      [0, 0.05],
      [5001, 0.05],
      [2.5, 0.05],
      [NaN, 0.05],
      [100, 0],
      [100, -0.1],
      [100, 1.01],
      [100, NaN],
    ]) {
      app.epochs = epochs;
      app.learningRate = rate;
      expect(check()).toContain('1–5000 epochs');
      await app.train();
      expect(app.training).toBe(false);
      expect(app.error).toContain('1–5000 epochs');
    }
    for (const [epochs, rate] of [
      [1, 1],
      [5000, 0.0001],
    ]) {
      app.epochs = epochs;
      app.learningRate = rate;
      expect(check()).toBe('');
    }
  });

  const pick = (...files: File[]) =>
    ({ target: { files, value: 'C:\\fakepath\\x' } }) as unknown as Event;

  it('refuses an input image of an unsupported format and keeps the previous one', async () => {
    const app = TestBed.createComponent(App).componentInstance;
    const previous = { name: 'shape.png', width: 10, height: 10, size: 1, url: 'data:input' };
    app.inputImage = previous;
    for (const name of ['notes.txt', 'shape.gif', 'shape.webp', 'shape']) {
      await app.upload(pick(new File(['x'], name)), 'recognition');
      expect(app.error).toBe('Choose a PNG, JPG or BMP image.');
      expect(app.inputImage).toBe(previous);
      expect(app.loading).toBe(false);
    }
  });

  it('shows a failed upload in an alert that can be dismissed', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const alert = () => element.querySelector('.error-banner[role="alert"]');
    expect(alert()).toBeNull();
    await app.upload(pick(new File(['x'], 'notes.txt')), 'recognition');
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();
    expect(alert()?.textContent).toContain('Choose a PNG, JPG or BMP image.');
    (alert()!.querySelector('button') as HTMLButtonElement).click();
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();
    expect(alert()).toBeNull();
  });

  it('asks for exactly one input image and ignores an empty choice', async () => {
    const app = TestBed.createComponent(App).componentInstance;
    await app.upload(pick(new File(['a'], 'a.png'), new File(['b'], 'b.png')), 'recognition');
    expect(app.error).toBe('Choose one PNG, JPG or BMP image.');
    expect(app.inputImage).toBeUndefined();
    app.error = '';
    await app.upload(pick(), 'recognition');
    expect(app.error).toBe('');
    expect(app.inputImage).toBeUndefined();
  });

  it('disables saving and ignores export and recognition until a result exists', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.inputImage = { name: 'shape.png', width: 10, height: 10, size: 1, url: 'data:input' };
    fixture.detectChanges();
    const buttons = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.export-row button'),
    ) as HTMLButtonElement[];
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every((button) => button.disabled)).toBe(true);
    const logged = app.logs.length;
    app.saveResult();
    await app.saveImage();
    await app.recognize();
    expect(app.logs.length).toBe(logged);
    expect(app.recognizing).toBe(false);
    expect(app.result).toBeUndefined();
  });

  describe('an uploaded input image', () => {
    const created: unknown[] = [];

    beforeEach(() => {
      created.length = 0;
      // jsdom neither decodes images nor creates object URLs.
      vi.stubGlobal(
        'Image',
        class {
          naturalWidth = 30;
          naturalHeight = 20;
          onload?: () => void;
          set src(_: string) {
            setTimeout(() => this.onload?.());
          }
        },
      );
      URL.createObjectURL = (blob: Blob) => {
        created.push(blob);
        return 'blob:copy';
      };
      URL.revokeObjectURL = () => {};
    });

    afterEach(() => vi.unstubAllGlobals());

    it('is copied into memory, so moving the original file cannot break recognition', async () => {
      const app = TestBed.createComponent(App).componentInstance;
      const file = new File([new Uint8Array([137, 80, 78, 71])], 'shape.png', {
        type: 'image/png',
      });
      await app.upload(pick(file), 'recognition');
      expect(app.error).toBe('');
      expect(app.inputImage).toMatchObject({ name: 'shape.png', width: 30, height: 20 });
      expect(created.length).toBe(1);
      expect(created[0]).not.toBeInstanceOf(File);
      expect((created[0] as Blob).size).toBe(4);
    });

    it('that can no longer be read is reported by its name', async () => {
      const app = TestBed.createComponent(App).componentInstance;
      const previous = { name: 'old.png', width: 10, height: 10, size: 1, url: 'data:old' };
      app.inputImage = previous;
      const moved = new File(['x'], 'moved.png');
      moved.arrayBuffer = () => Promise.reject(new DOMException('Gone', 'NotReadableError'));
      await app.upload(pick(moved), 'recognition');
      expect(app.error).toBe('Cannot read moved.png. Use a supported image file.');
      expect(app.inputImage).toBe(previous);
    });
  });

  it('sends the file name to the worker and resets progress when recognition fails', async () => {
    const app = TestBed.createComponent(App).componentInstance;
    const sent: any[] = [];
    (app as any).worker = { postMessage: (message: any) => sent.push(message), terminate() {} };
    app.trained = true;
    app.inputImage = { name: 'shape.jpg', width: 10, height: 10, size: 1, url: 'blob:copy' };
    await app.recognize();
    expect(sent.at(-1)).toMatchObject({ type: 'recognize', name: 'shape.jpg' });
    expect(app.progress).toBe(25);
    (app as any).onWorkerMessage({
      type: 'error',
      message: 'Cannot load shape.jpg: Failed to fetch.',
    });
    expect(app.recognizing).toBe(false);
    expect(app.progress).toBe(0);
    expect(app.trained).toBe(true);
    expect(app.error).toContain('shape.jpg');
  });
});
