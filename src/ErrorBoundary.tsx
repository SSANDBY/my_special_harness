import { Component, type ReactNode } from 'react'

export default class ErrorBoundary extends Component<{ name?: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 16, color: '#f88', fontFamily: 'monospace', fontSize: 12, whiteSpace: 'pre-wrap', overflow: 'auto', height: '100%' }}>
          <h3 style={{ margin: '0 0 8px' }}>[{this.props.name ?? 'app'}] crashed</h3>
          {this.state.error.message}
          {'\n'}{this.state.error.stack}
        </div>
      )
    }
    return this.props.children
  }
}
