declare module '*.wasm' {
  const wasmModule: WebAssembly.Module
  export default wasmModule
}

declare module 'cloudflare:workers' {
  export interface WorkflowEvent<Payload = unknown> {
    payload: Payload
    timestamp: Date
    instanceId: string
  }

  export interface WorkflowStep {
    do<T>(name: string, callback: () => Promise<T>): Promise<T>
    sleep(name: string, duration: string | number): Promise<void>
  }

  export class WorkflowEntrypoint<Env = unknown, Params = unknown> {
    protected env: Env
    run(event: WorkflowEvent<Params>, step: WorkflowStep): Promise<unknown>
  }
}
