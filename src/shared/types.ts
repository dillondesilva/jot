export const DEFAULT_MAX_WORDS = 800;
export const DEFAULT_PORT = 4721;
export const MIN_MAX_WORDS = 50;
export const MAX_MAX_WORDS = 5000;

export interface JotConfig {
  maxWords: number;
  port: number;
}

export interface JotConfigResponse {
  effective: JotConfig;
  system: Partial<JotConfig>;
  project: Partial<JotConfig>;
  projectRoot: string;
  jotsDir: string;
  skillInstalled: boolean;
}

export interface JotSummary {
  slug: string;
  title: string;
  excerpt: string;
  wordCount: number;
  createdAt: string;
  updatedAt: string;
  diagrams: string[];
  images: string[];
}

export interface JotDocument extends JotSummary {
  body: string;
}

export interface SaveJotPayload {
  slug?: string;
  title: string;
  body: string;
}

export interface DiagramSummary {
  name: string;
  hasSvg: boolean;
  updatedAt: string;
}

export interface SaveDiagramPayload {
  name?: string;
  sceneJson: string;
  svg: string;
}

export interface InitResult {
  status: "created" | "already_exists";
  projectRoot: string;
  jotsDir: string;
  diagramsDir: string;
  assetsDir: string;
  configPath: string;
  skillPath: string;
  createdPaths: string[];
}
