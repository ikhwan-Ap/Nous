// Nous Workspace API Types

export interface Project {
  slug: string;
  label: string;
  name?: string;
  rootExists?: boolean;
}

export interface ProjectListResponse {
  known?: Project[];
  projects?: Project[];
  activeProject?: string;
  projectsRoot?: string;
}
