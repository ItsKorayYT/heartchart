// Points use a 24-unit coordinate system shared by the picker and chart.
type Marker = { name: string; color?: string; points: [number, number][]; anchor: [number, number] }
export const chartMarkers: Record<string, Marker> = {
  markerUp: {
    name: 'Up arrow', color: '#42c7a0',
    anchor: [12, 2],
    points: [[12, 2], [21, 12], [16, 12], [16, 22], [8, 22], [8, 12], [3, 12]]
  },
  markerDown: {
    name: 'Down arrow', color: '#eb7383',
    anchor: [12, 22],
    points: [[12, 22], [3, 12], [8, 12], [8, 2], [16, 2], [16, 12], [21, 12]]
  },
  markerFlag: {
    name: 'Flag',
    anchor: [4, 22],
    points: [[4, 22], [4, 3], [20, 3], [16, 8], [20, 13], [6, 13], [6, 22]]
  },
  markerStar: {
    name: 'Star', color: '#d9b37e',
    anchor: [12, 12],
    points: [[12, 2], [15, 9], [22, 9], [17, 14], [18, 22], [12, 18], [6, 22], [7, 14], [2, 9], [9, 9]]
  },
  markerDiamond: {
    name: 'Diamond',
    anchor: [12, 12],
    points: [[12, 2], [21, 12], [12, 22], [3, 12]]
  },
  markerBolt: {
    name: 'Lightning bolt',
    anchor: [12, 12],
    points: [[15, 2], [4, 14], [11, 14], [9, 22], [21, 9], [14, 9]]
  },
}
