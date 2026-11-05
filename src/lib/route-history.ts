import type { PlannedRoute } from './route-planner'

export interface RouteSnapshot { routes: PlannedRoute[]; activeId: string | null }

/** Undo snapshots are kept in memory; route data itself is saved separately. */
export class RouteHistory {
  private snapshots: RouteSnapshot[] = []
  private previousAction: string | null = null

  get canUndo(): boolean { return this.snapshots.length > 0 }

  record(snapshot: RouteSnapshot, action: string): void {
    if (!((action.startsWith('rename:') || action.startsWith('color:')) && this.previousAction === action)) {
      this.snapshots.push({
        routes: snapshot.routes.map(route => ({ ...route, segmentIds: [...route.segmentIds],
          ...(route.waypoints ? { waypoints: route.waypoints.map(point => ({ ...point, coordinate: [...point.coordinate] as [number, number] })) } : {}) })),
        activeId: snapshot.activeId
      })
      if (this.snapshots.length > 100) this.snapshots.shift()
    }
    this.previousAction = action
  }

  finishAction(): void { this.previousAction = null }

  undo(): RouteSnapshot | undefined {
    this.previousAction = null
    return this.snapshots.pop()
  }
}
