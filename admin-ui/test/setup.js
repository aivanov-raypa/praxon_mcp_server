// jsdom has no canvas: the animated pieces (orb, radar) check for a 2D context and draw nothing without one.
HTMLCanvasElement.prototype.getContext = () => null;
