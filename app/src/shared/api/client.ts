import { demoMode } from './demo-mode';
import { getRequestWorkspace } from './workspace-selection';
import { authClient } from './auth-client';
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly importFailureId?: string,
  ) {
    super(message);
  }
}
async function fetchResponse(path: string, options: RequestInit = {}): Promise<Response> {
  if (demoMode) {
    const { demoRequest } = await import('../../app/tour/demo-api');
    return Response.json(demoRequest(path, options));
  }
  const workspaceId = getRequestWorkspace();
  if (!navigator.onLine)
    throw new ApiError(
      'Você está sem conexão. Seus dados serão carregados quando a internet voltar.',
      0,
    );
  const { data } = await authClient.auth.getSession();
  const headers = new Headers(options.headers);
  if (data.session) headers.set('Authorization', `Bearer ${data.session.access_token}`);
  if (workspaceId && !/^\/workspaces(?:$|[/?])/.test(path))
    headers.set('X-Workspace-Id', workspaceId);
  if (options.body && !(options.body instanceof FormData))
    headers.set('Content-Type', 'application/json');
  const response = await fetch('/v1' + path, { ...options, headers, cache: 'no-store' });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw new ApiError(
      typeof problem.title === 'string' ? problem.title : 'Não foi possível concluir a operação.',
      response.status,
    );
  }
  return response;
}
export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  return (await fetchResponse(path, options)).json();
}
export async function requestBlob(path: string): Promise<Blob> {
  return (await fetchResponse(path)).blob();
}
export const jsonBody = (data: unknown) => JSON.stringify(data);

export async function uploadForm<T>(
  path: string,
  body: FormData,
  onProgress: (percent: number) => void,
  onSent: () => void,
): Promise<T> {
  if (demoMode) {
    const { demoUpload } = await import('../../app/tour/demo-api');
    onProgress(45);
    await new Promise((resolve) => window.setTimeout(resolve, 250));
    onSent();
    return demoUpload(path, body) as T;
  }
  const workspaceId = getRequestWorkspace();
  const { data } = await authClient.auth.getSession();
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/v1' + path);
    xhr.responseType = 'json';
    if (data.session) xhr.setRequestHeader('Authorization', `Bearer ${data.session.access_token}`);
    if (workspaceId) xhr.setRequestHeader('X-Workspace-Id', workspaceId);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.floor((100 * event.loaded) / event.total));
    };
    xhr.upload.onload = onSent;
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response !== null) {
        resolve(xhr.response as T);
      } else {
        reject(
          new ApiError(
            xhr.response?.title ?? 'Não foi possível enviar o arquivo.',
            xhr.status,
            xhr.getResponseHeader('X-Import-Failure-Id') ?? undefined,
          ),
        );
      }
    };
    xhr.onerror = () => reject(new ApiError('A conexão caiu durante o envio.', 0));
    xhr.send(body);
  });
}
