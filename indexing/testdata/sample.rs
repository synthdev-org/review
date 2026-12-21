use std::io;
use crate::util::{helper, tool as t};
pub use other::reexported;
use wild::*;

pub mod outer {
    pub mod inner {
        pub fn nested() {
            super::top_helper();
        }
    }
}

pub struct Widget {
    name: String,
}

pub enum Kind {
    A,
}

pub trait Greeter {
    fn greet(&self) -> String;
    fn shout(&self) -> String {
        self.greet()
    }
}

impl Widget {
    pub fn new() -> Self {
        Widget { name: String::new() }
    }
    pub fn run(&self) {
        helper();
        self.name.len();
        Widget::new();
    }
}

impl Greeter for Widget {
    fn greet(&self) -> String {
        String::new()
    }
}

fn main() {
    println!("hi");
}
